<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Pure logic for occ projecthub:attach-board-files (migrated Basecamp files attached to
 * migrated Message Board posts and comments). No Nextcloud types, so it is unit-tested directly.
 */
final class AttachFilesPolicy {

    public const DEST_DIR = '.Message Board Files'; // hidden since the 2026-11-13 cleanup renamed the existing folders
    public const KINDS = ['message', 'comment'];
    public const BODY_MAX = 20000;

    /** @return list<string> problems; empty when the row is usable */
    public static function validateRow(mixed $row): array {
        if (!is_array($row)) {
            return ['row is not an object'];
        }
        $p = [];
        if (!in_array($row['bc_kind'] ?? null, self::KINDS, true)) {
            $p[] = 'bc_kind must be message|comment';
        }
        $id = $row['bc_id'] ?? null;
        if ((!is_string($id) && !is_int($id)) || !preg_match('/^[0-9]+$/', (string)$id)) {
            $p[] = 'bc_id must be a number';
        }
        $gf = $row['groupfolder_id'] ?? null;
        if ((!is_int($gf) && !(is_string($gf) && ctype_digit($gf))) || (int)$gf <= 0) {
            $p[] = 'groupfolder_id must be a positive integer';
        }
        $src = $row['source_path'] ?? null;
        if (!is_string($src) || self::cleanPath($src) === null) {
            $p[] = 'source_path must be a relative path without .. segments';
        }
        $name = $row['filename'] ?? null;
        if (!is_string($name) || !self::validFilename($name)) {
            $p[] = 'filename must be a plain file name (no slash, no control chars, max 255)';
        }
        $sha = $row['sha256'] ?? null;
        if (!is_string($sha) || !preg_match('/^[0-9a-f]{64}$/i', $sha)) {
            $p[] = 'sha256 must be 64 hex characters';
        }
        return $p;
    }

    public static function validFilename(string $n): bool {
        return $n !== '' && $n !== '.' && $n !== '..' && mb_strlen($n) <= 255
            && !preg_match('#[/\\\\\x00-\x1f\x7f]#', $n);
    }

    /**
     * Imported names never start with a period: those files are hidden in Files
     * and Docs. ".env" -> "env"; a name that is only dots/spaces falls back to "file".
     */
    public static function cleanName(string $n): string {
        $c = ltrim($n, ". \t");
        return $c === '' ? 'file' : $c;
    }

    /** Normalise a groupfolder-relative path; null when empty or it would escape the root. */
    public static function cleanPath(string $p): ?string {
        $parts = [];
        foreach (explode('/', $p) as $seg) {
            if ($seg === '' || $seg === '.') {
                continue;
            }
            if ($seg === '..' || preg_match('#[\x00-\x1f\x7f]#', $seg)) {
                return null;
            }
            $parts[] = $seg;
        }
        return $parts === [] ? null : implode('/', $parts);
    }

    /** Where a name clash puts the file: "a.pdf" -> "a (bc-12).pdf". */
    public static function clashName(string $filename, string $bcId): string {
        $dot = strrpos($filename, '.');
        if ($dot === false || $dot === 0) {
            return $filename . ' (bc-' . $bcId . ')';
        }
        return substr($filename, 0, $dot) . ' (bc-' . $bcId . ')' . substr($filename, $dot);
    }

    /**
     * Decide the destination name inside the per-post folder.
     *
     * @param array<string, string> $existing file name => sha256 already in the folder
     * @return array{name:string, action:string} action: create | exists | conflict
     */
    public static function destination(string $filename, string $bcId, string $sha, array $existing): array {
        $sha = strtolower($sha);
        foreach ([$filename, self::clashName($filename, $bcId)] as $name) {
            if (!array_key_exists($name, $existing)) {
                return ['name' => $name, 'action' => 'create'];
            }
            if (strtolower($existing[$name]) === $sha) {
                return ['name' => $name, 'action' => 'exists'];
            }
        }
        return ['name' => self::clashName($filename, $bcId), 'action' => 'conflict'];
    }

    public static function escapeLabel(string $s): string {
        return (string)preg_replace('/[\[\]\\\\]/', '\\\\$0', $s);
    }

    public static function isBasecampUrl(string $url): bool {
        $host = parse_url(trim($url), PHP_URL_HOST);
        return is_string($host) && (bool)preg_match('/(^|\.)basecamp(usercontent)?\.com$/i', $host);
    }

    /**
     * Put an internal file link into a post or comment body (markdown).
     *
     * @return array{body:string, outcome:string} outcome: already | replaced | linked
     */
    public static function applyLink(string $body, string $filename, string $url): array {
        if (preg_match('#' . preg_quote($url, '#') . '(?![0-9A-Za-z])#', $body)) {
            return ['body' => $body, 'outcome' => 'already'];
        }
        $n = 0;
        $out = preg_replace_callback(
            '/\[((?:[^\]\\\\\n]|\\\\.)*)\]\(([^()\s]*)\)/u',
            static function (array $m) use ($filename, $url, &$n): string {
                $label = (string)preg_replace('/\\\\(.)/su', '$1', $m[1]);
                if ($label !== $filename || !self::isBasecampUrl($m[2])) {
                    return $m[0];
                }
                $n++;
                return '[' . $m[1] . '](' . $url . ')';
            },
            $body,
        );
        if ($n > 0 && is_string($out)) {
            return ['body' => $out, 'outcome' => 'replaced'];
        }
        $line = "\u{1F4CE} [" . self::escapeLabel($filename) . '](' . $url . ')';
        $trim = rtrim($body);
        if ($trim === '') {
            return ['body' => $line, 'outcome' => 'linked'];
        }
        // Consecutive attachments stack on adjacent lines; the first one opens a paragraph.
        $nl = strrpos($trim, "\n");
        $last = $nl === false ? $trim : substr($trim, $nl + 1);
        $sep = str_starts_with($last, "\u{1F4CE} ") ? "\n" : "\n\n";
        return ['body' => $trim . $sep . $line, 'outcome' => 'linked'];
    }

    public static function fits(string $body): bool {
        return mb_strlen($body) <= self::BODY_MAX;
    }

    /**
     * @param list<array<string, mixed>> $records ledger records: outcome (linked|replaced|already|unmatched|error), copied (bool)
     * @return array<string, int>
     */
    public static function summarize(array $records): array {
        $s = ['copied' => 0, 'linked' => 0, 'replaced' => 0, 'already' => 0, 'unmatched' => 0, 'error' => 0];
        foreach ($records as $r) {
            if (!empty($r['copied'])) {
                $s['copied']++;
            }
            $o = (string)($r['outcome'] ?? '');
            if (isset($s[$o])) {
                $s[$o]++;
            }
        }
        return $s;
    }
}
