<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Ledger for occ projecthub:import-board: one row per imported Basecamp record,
 * mapping it to the announcement or comment it became. Re-runs consult it so
 * nothing is created twice, and rollback deletes exactly the ids listed here.
 */
class Version151Date20261027000000 extends SimpleMigrationStep {

    public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
        /** @var ISchemaWrapper $schema */
        $schema = $schemaClosure();
        if ($schema->hasTable('ph_board_import')) {
            return null;
        }
        $t = $schema->createTable('ph_board_import');
        $t->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
        $t->addColumn('bc_kind', Types::STRING, ['notnull' => true, 'length' => 16]); // message | comment
        $t->addColumn('bc_id', Types::STRING, ['notnull' => true, 'length' => 32]);
        $t->addColumn('nc_id', Types::BIGINT, ['notnull' => true]);        // announcement_id or comments.id
        $t->addColumn('announcement_id', Types::BIGINT, ['notnull' => true]); // owning announcement
        $t->addColumn('collective_id', Types::INTEGER, ['notnull' => true]);
        $t->addColumn('batch', Types::STRING, ['notnull' => false, 'length' => 64]);
        $t->addColumn('created_at', Types::INTEGER, ['notnull' => true]);
        $t->setPrimaryKey(['id']);
        $t->addUniqueIndex(['bc_kind', 'bc_id'], 'ph_bimport_bc');
        $t->addIndex(['announcement_id'], 'ph_bimport_ann');
        $t->addIndex(['collective_id'], 'ph_bimport_coll');
        return $schema;
    }
}
