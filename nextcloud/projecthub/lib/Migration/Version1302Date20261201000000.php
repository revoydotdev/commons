<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/** Meeting notices (MeetingReminderService): tracked meetings, and one row per notice sent. */
class Version1302Date20261201000000 extends SimpleMigrationStep {

    public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
        /** @var ISchemaWrapper $schema */
        $schema = $schemaClosure();
        $changed = false;

        if (!$schema->hasTable('projecthub_meetings')) {
            $t = $schema->createTable('projecthub_meetings');
            $t->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
            $t->addColumn('calendar_id', Types::BIGINT, ['notnull' => true]);
            $t->addColumn('object_uri', Types::STRING, ['notnull' => true, 'length' => 255]);
            $t->addColumn('room_token', Types::STRING, ['notnull' => true, 'length' => 32]);
            $t->addColumn('created_at', Types::INTEGER, ['notnull' => true]);
            $t->setPrimaryKey(['id']);
            $t->addUniqueIndex(['calendar_id', 'object_uri'], 'ph_meet_object');
            $changed = true;
        }

        if (!$schema->hasTable('projecthub_meeting_sends')) {
            $t = $schema->createTable('projecthub_meeting_sends');
            $t->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
            $t->addColumn('meeting_id', Types::BIGINT, ['notnull' => true]);
            $t->addColumn('occurrence', Types::BIGINT, ['notnull' => true]);
            $t->addColumn('kind', Types::STRING, ['notnull' => true, 'length' => 16]);
            $t->addColumn('recipient', Types::STRING, ['notnull' => true, 'length' => 255]);
            $t->addColumn('sent_at', Types::INTEGER, ['notnull' => true]);
            $t->setPrimaryKey(['id']);
            $t->addUniqueIndex(['meeting_id', 'occurrence', 'kind', 'recipient'], 'ph_meet_send');
            $changed = true;
        }

        return $changed ? $schema : null;
    }
}
