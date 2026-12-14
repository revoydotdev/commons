<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Author-chosen email recipients of a Message Board post (spec
 * project-notifications §5.6, WP 2-B): one row per picked uid, or one row
 * with uid '*' for "Everyone in {Group}". BoardEventFeed::collect() reads it;
 * every recipient is still re-checked for membership and email level then.
 */
class Version1300Date20261124000000 extends SimpleMigrationStep {

    public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
        /** @var ISchemaWrapper $schema */
        $schema = $schemaClosure();
        if ($schema->hasTable('projecthub_post_notify')) {
            return null;
        }
        $t = $schema->createTable('projecthub_post_notify');
        $t->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
        $t->addColumn('post_id', Types::BIGINT, ['notnull' => true]);
        $t->addColumn('uid', Types::STRING, ['notnull' => true, 'length' => 64]);
        $t->addColumn('created_at', Types::INTEGER, ['notnull' => true]);
        $t->setPrimaryKey(['id']);
        $t->addUniqueIndex(['post_id', 'uid'], 'ph_pnotify_post_uid');
        return $schema;
    }
}
