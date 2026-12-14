<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Pure logic for occ projecthub:relink-board-links: rewrites Basecamp URLs in migrated
 * Message Board markdown according to a reviewed map. No I/O.
 *
 * Map entry per exact URL: ['action' => 'replace', 'replacement' => '<https url>'] or ['action' => 'unlink'].
 * URLs absent from the map (or action 'keep') are left untouched.
 *
 *   [label](URL)   replace -> [label](NEW)   (label rewritten too when it is the URL itself)
 *                  unlink  -> label          (a label that is the URL itself is dropped)
 *   ![alt](URL)    replace -> ![alt](NEW)    unlink -> alt
 *   <URL>          replace -> <NEW>          unlink -> ''
 *   bare URL       replace -> NEW            unlink -> ''
 */
final class RelinkPolicy {
    /** Same URL shape the mapping was extracted with. Balanced "(1)" inside a URL (Basecamp's
     *  "Logo%20(1).png" download names) is part of it; an unbalanced ")" closes the markdown link. */
    public const URL = 'https?://[a-z0-9.]*basecamp\.com(?:[^\s()\]>"<]|\([^\s()\]>"<]*\))*';

    /**
     * @param array<string, mixed> $map
     * @return array<string, string> problems keyed by URL (empty when valid)
     */
    public static function validateMap(array $map): array {
        $p = [];
        foreach ($map as $url => $e) {
            $url = (string)$url;
            if (!preg_match('~^' . self::URL . '$~i', $url)) {
                $p[$url] = 'not a Basecamp URL';
                continue;
            }
            $a = is_array($e) ? ($e['action'] ?? null) : null;
            if ($a === 'replace') {
                $r = (string)($e['replacement'] ?? '');
                if (!preg_match('~^https://[^\s()<>\[\]"]+$~', $r) || self::isBasecamp($r)) {
                    $p[$url] = 'replacement must be a non-Basecamp https URL without spaces/brackets';
                }
            } elseif ($a !== 'unlink' && $a !== 'keep') {
                $p[$url] = 'action must be replace|unlink|keep';
            }
        }
        return $p;
    }

    public static function isBasecamp(string $url): bool {
        return (bool)preg_match('~^' . self::URL . '$~i', $url);
    }

    /**
     * @param array<string, array{action: string, replacement?: string}> $map
     * @return array{body: string, replaced: int, unlinked: int, unknown: list<string>}
     */
    public static function rewrite(string $body, array $map): array {
        $replaced = 0;
        $unlinked = 0;
        $unknown = [];
        $u = self::URL;
        $re = '~(?<img>!?)\[(?<label>(?:\\\\.|[^\]\\\\])*)\]\((?<lurl>' . $u . ')\)'
            . '|<(?<aurl>' . $u . ')>'
            . '|(?<burl>' . $u . ')~i';
        $out = preg_replace_callback($re, static function (array $m) use ($map, &$replaced, &$unlinked, &$unknown): string {
            $url = ($m['lurl'] ?? '') !== '' ? $m['lurl'] : (($m['aurl'] ?? '') !== '' ? $m['aurl'] : ($m['burl'] ?? ''));
            $e = $map[$url] ?? null;
            $tail = '';
            if ($e === null && ($m['burl'] ?? '') !== '' && preg_match('~^(.*?)([.,;:!?\'*_]+)$~s', $url, $t) && isset($map[$t[1]])) {
                // a bare URL that ends a sentence: the punctuation is prose, not URL
                [$url, $tail, $e] = [$t[1], $t[2], $map[$t[1]]];
            }
            $action = is_array($e) ? ($e['action'] ?? 'keep') : 'keep';
            if ($e === null) {
                $unknown[] = $url;
            }
            if ($action !== 'replace' && $action !== 'unlink') {
                if (($m['lurl'] ?? '') !== '' && $m['label'] !== $url && preg_match('~' . self::URL . '~i', $m['label'])) {
                    $inner = self::rewrite($m['label'], $map);
                    $replaced += $inner['replaced'];
                    $unlinked += $inner['unlinked'];
                    array_push($unknown, ...$inner['unknown']);
                    return $m['img'] . '[' . $inner['body'] . '](' . $url . ')';
                }
                return $m[0];
            }
            $new = (string)($e['replacement'] ?? '');
            if (($m['lurl'] ?? '') !== '') {
                $label = $m['label'];
                if ($label !== $url && preg_match('~' . self::URL . '~i', $label)) {
                    // the visible text is itself a (different) Basecamp URL: rewrite it in the same pass
                    $inner = self::rewrite($label, $map);
                    $label = $inner['body'];
                    $replaced += $inner['replaced'];
                    $unlinked += $inner['unlinked'];
                    array_push($unknown, ...$inner['unknown']);
                }
                if ($action === 'replace') {
                    $replaced++;
                    if ($label === $url) {
                        $label = $new;
                    }
                    return $m['img'] . '[' . $label . '](' . $new . ')';
                }
                $unlinked++;
                return $label === $url ? '' : $label;
            }
            if (($m['aurl'] ?? '') !== '') {
                $action === 'replace' ? $replaced++ : $unlinked++;
                return $action === 'replace' ? '<' . $new . '>' : '';
            }
            $action === 'replace' ? $replaced++ : $unlinked++;
            return ($action === 'replace' ? $new : '') . $tail;
        }, $body);
        return ['body' => (string)$out, 'replaced' => $replaced, 'unlinked' => $unlinked, 'unknown' => array_values(array_unique($unknown))];
    }
}
