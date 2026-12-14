<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\IConfig;

/** Home-page categories, stored in app config `projecthub` key `categories`. */
class CategoryService {

    public const APP = 'projecthub';
    public const KEY = 'categories';

    public function __construct(private IConfig $config) {
    }

    /** @return list<array{key:string,label:string}> in display order */
    public function all(): array {
        $categories = GroupAdminPolicy::parseCategories($this->config->getAppValue(self::APP, self::KEY, ''));
        if ($categories === []) {
            return [['key' => GroupAdminPolicy::FALLBACK_KEY, 'label' => 'Other groups']];
        }
        return $categories;
    }

    /** @return list<string> */
    public function keys(): array {
        return GroupAdminPolicy::keys($this->all());
    }

    /** @param list<array{key:string,label:string}> $categories */
    public function save(array $categories): void {
        $this->config->setAppValue(self::APP, self::KEY, GroupAdminPolicy::serializeCategories($categories));
    }

    /** @param list<string>|null $keys keys() when the caller has it already */
    public function categoryFor(string $name, string $override, ?array $keys = null): string {
        return GroupAdminPolicy::categoryFor($name, $override, $keys ?? $this->keys());
    }

    public function overrideFor(int $collectiveId): string {
        return $this->config->getAppValue(self::APP, 'category.' . $collectiveId, '');
    }

    /** Every stored category override by collective id, from one key listing. @return array<int, string> */
    public function overridesFor(): array {
        $out = [];
        foreach ($this->config->getAppKeys(self::APP) as $key) {
            if (str_starts_with($key, 'category.') && ctype_digit(substr($key, 9))) {
                $out[(int)substr($key, 9)] = $this->config->getAppValue(self::APP, $key, '');
            }
        }
        return $out;
    }
}
