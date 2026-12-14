<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Reply by email (spec project-notifications §5.5, reply §8; WP 3-A):
 * hashed reply tokens, and one row per inbound message that was posted so a
 * redelivered webhook never posts twice.
 */
class Version1301Date20261124000000 extends SimpleMigrationStep {

    public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
        /** @var ISchemaWrapper $schema */
        $schema = $schemaClosure();
        $changed = false;

        if (!$schema->hasTable('projecthub_reply_tokens')) {
            $t = $schema->createTable('projecthub_reply_tokens');
            $t->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
            $t->addColumn('token_hash', Types::STRING, ['notnull' => true, 'length' => 64]);
            $t->addColumn('uid', Types::STRING, ['notnull' => true, 'length' => 64]);
            $t->addColumn('recipient_email', Types::STRING, ['notnull' => true, 'length' => 255]);
            $t->addColumn('object_type', Types::STRING, ['notnull' => true, 'length' => 32]);
            $t->addColumn('object_id', Types::STRING, ['notnull' => true, 'length' => 64]);
            $t->addColumn('parent_id', Types::STRING, ['notnull' => false, 'length' => 64]);
            $t->addColumn('thread_id', Types::STRING, ['notnull' => false, 'length' => 64]);
            $t->addColumn('event_key', Types::STRING, ['notnull' => true, 'length' => 64]);
            $t->addColumn('created_at', Types::INTEGER, ['notnull' => true]);
            $t->addColumn('expires_at', Types::INTEGER, ['notnull' => true]);
            $t->addColumn('use_count', Types::SMALLINT, ['notnull' => true, 'default' => 0]);
            $t->addColumn('max_uses', Types::SMALLINT, ['notnull' => true, 'default' => 10]);
            $t->addColumn('last_used_at', Types::INTEGER, ['notnull' => false]);
            $t->addColumn('revoked_at', Types::INTEGER, ['notnull' => false]);
            $t->setPrimaryKey(['id']);
            $t->addUniqueIndex(['token_hash'], 'ph_rtok_hash');
            $t->addIndex(['uid'], 'ph_rtok_uid');
            $t->addIndex(['expires_at'], 'ph_rtok_expires');
            $t->addIndex(['event_key', 'uid'], 'ph_rtok_event_uid');
            $changed = true;
        }

        if (!$schema->hasTable('projecthub_reply_posts')) {
            $t = $schema->createTable('projecthub_reply_posts');
            $t->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
            $t->addColumn('inbound_hash', Types::STRING, ['notnull' => true, 'length' => 64]);
            $t->addColumn('token_id', Types::BIGINT, ['notnull' => true]);
            $t->addColumn('uid', Types::STRING, ['notnull' => true, 'length' => 64]);
            $t->addColumn('object_type', Types::STRING, ['notnull' => true, 'length' => 32]);
            $t->addColumn('object_id', Types::STRING, ['notnull' => true, 'length' => 64]);
            $t->addColumn('post_ref', Types::STRING, ['notnull' => false, 'length' => 64]);
            $t->addColumn('created_at', Types::INTEGER, ['notnull' => true]);
            $t->setPrimaryKey(['id']);
            $t->addUniqueIndex(['inbound_hash'], 'ph_rpost_inbound');
            $t->addIndex(['created_at'], 'ph_rpost_created');
            $changed = true;
        }

        return $changed ? $schema : null;
    }
}
