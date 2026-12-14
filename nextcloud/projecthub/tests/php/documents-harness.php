<?php
// Behaviour harness for DocumentsService / DocumentsController. It declares
// minimal stand-ins for the OCP types the code touches, runs scenarios against
// fakes and prints one JSON object. Run by tests/documents.test.mjs.
declare(strict_types=1);

namespace OCP\Files { interface IRootFolder {} interface Folder {} interface File {} interface IFilenameValidator {}
  class NotFoundException extends \Exception {} class NotPermittedException extends \Exception {}
  class AlreadyExistsException extends \Exception {} class InvalidPathException extends \Exception {} }
namespace OCP\Files\Template { interface ITemplateManager {} }
namespace OCP\App { interface IAppManager {} }
namespace OCP { interface IConfig {} interface IDBConnection {} interface IURLGenerator {} interface IUserManager {} interface IRequest {} }
namespace OCP\DB\QueryBuilder { interface IQueryBuilder { const PARAM_STR = 2; const PARAM_STR_ARRAY = 102; } }
namespace Psr\Log { interface LoggerInterface {} }
namespace OCP\AppFramework\Services { interface IInitialState {} }
namespace OCP\AppFramework { class Controller { public function __construct(string $a, \OCP\IRequest $r) {} }
  class Http { const STATUS_CREATED = 201; const STATUS_BAD_REQUEST = 400; const STATUS_UNAUTHORIZED = 401;
    const STATUS_FORBIDDEN = 403; const STATUS_NOT_FOUND = 404; const STATUS_CONFLICT = 409;
    const STATUS_INTERNAL_SERVER_ERROR = 500; const STATUS_SERVICE_UNAVAILABLE = 503; } }
namespace OCP\AppFramework\Http {
  class DataResponse { public function __construct(public array $data = [], public int $status = 200) {} }
}
namespace OCP\AppFramework\Http { class TemplateResponse {} }
namespace OCP { class Util {} }
namespace OCP\AppFramework\Http\Attribute { #[\Attribute] class NoAdminRequired {} #[\Attribute] class NoCSRFRequired {} }

namespace Harness {
use OCA\ProjectHub\Service\{CollectivesAdapter, DocumentsService, DocumentsException, ResourceResolver, ProjectAccessService, NotMemberException};
use OCA\ProjectHub\Controller\DocumentsController;
use OCP\Files\{NotFoundException, NotPermittedException};

$root = dirname(__DIR__, 2);
foreach (['NotMemberException', 'DocumentsException', 'ResourceResolver', 'CollectivesAdapter', 'ProjectAccessService', 'DocumentsService'] as $f) {
    require_once "$root/lib/Service/$f.php";
}
require_once "$root/lib/Controller/DocumentsController.php";

class FakeStorage { public function __construct(public string $id) {} public function getId() { return $this->id; } }
class FakeFile implements \OCP\Files\File {
    public bool $deleted = false;
    public function __construct(public string $name, public int $size, public int $id = 77) {}
    public function getSize() { return $this->size; } public function getId() { return $this->id; }
    public function putContent($c) { $this->size = strlen($c); } public function delete() { $this->deleted = true; }
}
class FakeFolder implements \OCP\Files\Folder {
    public array $children = [];
    public function __construct(public string $name, public bool $creatable = true, public ?FakeStorage $storage = null) {}
    public function getName() { return $this->name; } public function getStorage() { return $this->storage; }
    public function isCreatable() { return $this->creatable; }
    public function get($n) { if (!isset($this->children[$n])) { throw new NotFoundException(); } return $this->children[$n]; }
    public function newFile($n, $c = null) { if (!$this->creatable) { throw new NotPermittedException(); } $this->newFiles[] = $n; return $this->children[$n] = new FakeFile($n, strlen((string)$c)); }
    public array $newFiles = [];
    public function newFolder($n) { if (!$this->creatable) { throw new NotPermittedException(); } return $this->children[$n] = new FakeFolder($n, true); }
    public function getNonExistingName($n) {
        if (!isset($this->children[$n])) return $n;
        $i = 2; $p = pathinfo($n);
        while (isset($this->children[$p['filename'] . " ($i)." . $p['extension']])) $i++;
        return $p['filename'] . " ($i)." . $p['extension'];
    }
}
class FakeRoot implements \OCP\Files\IRootFolder { public function __construct(public FakeFolder $home) {} public function getUserFolder($u) { return $this->home; } }
class FakeTemplates implements \OCP\Files\Template\ITemplateManager {
    public array $created = [];
    public function __construct(public FakeFolder $docs, public int $size, public bool $throw = false) {}
    public function createFromTemplate($path, $t = '', $ty = 'user', $f = []) {
        if ($this->throw) throw new NotPermittedException();
        $this->created[] = $path;
        $this->docs->children[basename($path)] = new FakeFile(basename($path), $this->size);
        return [];
    }
}
class FakeApps implements \OCP\App\IAppManager {
    public function __construct(public bool $enabled, public string $path) {}
    public function isEnabledForUser($a, $u = null) { return $this->enabled; } public function getAppPath($a) { return $this->path; }
}
class FakeConfig implements \OCP\IConfig { public function __construct(public string $wopi) {} public function getAppValue($a, $k, $d = '') { return $this->wopi; } }
class FakeValidator implements \OCP\Files\IFilenameValidator { public function validateFilename($n) {} }
class FakeUrl implements \OCP\IURLGenerator { public function linkToRoute($n, $p = []) { return '/apps/files/'; } }
class FakeUsers implements \OCP\IUserManager { public function get($u) { return new \stdClass; } }
class FakeLog implements \Psr\Log\LoggerInterface { public function warning($m, $c = []) {} }
class FakeColl extends CollectivesAdapter { public function __construct() {} public function recentPages(string $u, int $id, int $l = 5): array { return [['title' => 'Notes', 'emoji' => '', 'url' => '/w/1', 'ts' => 5]]; } }
class FakeState implements \OCP\AppFramework\Services\IInitialState {}
class FakeDb implements \OCP\IDBConnection {}
class FakeResolver extends ResourceResolver { public function __construct(public ?int $fid) {} public function groupFolderId(string $n, ?int $cid = null): ?int { return $this->fid; } }

/** Build a service + the fakes for one scenario. */
function scenario(array $o = []): array {
    $o += ['enabled' => true, 'wopi' => 'https://x', 'storageId' => 'local::/d/__groupfolders/5/', 'fid' => 5,
           'mountCreatable' => true, 'size' => 100,
           'tplThrow' => false, 'tplDir' => null, 'existing' => []];
    $mount = new FakeFolder('Team', $o['mountCreatable'], new FakeStorage($o['storageId']));
    foreach ($o['existing'] as $n) $mount->children[$n] = new FakeFile($n, 1);
    $home = new FakeFolder('home'); $home->children['Team'] = $mount;
    $tpl = new FakeTemplates($mount, $o['size'], $o['tplThrow']);
    $svc = new DocumentsService(new FakeRoot($home), $tpl, new FakeApps($o['enabled'], $o['tplDir'] ?? ''), new FakeConfig($o['wopi']),
        new FakeValidator, new FakeUrl, new FakeUsers, new FakeDb, new FakeResolver($o['fid']), new FakeLog);
    return [$svc, $tpl, $mount];
}
function code(callable $f): string {
    try { $r = $f(); return is_array($r) ? 'ok' : 'ok'; } catch (DocumentsException $e) { return $e->errorCode; }
}
$c = ['id' => 3, 'name' => 'Team'];
$out = [];

// sanitising
$out['sanitize'] = [
    DocumentsService::sanitizeName('a/b:c.docx', 'docx', 'X'),
    DocumentsService::sanitizeName("  \t ", 'docx', 'Untitled document'),
    DocumentsService::sanitizeName('../x', 'xlsx', 'X'),
    DocumentsService::sanitizeName(null, 'pptx', 'Untitled presentation'),
    mb_strlen(DocumentsService::sanitizeName(str_repeat('é', 300), 'docx', 'X')),
    DocumentsService::sanitizeName('Budget.XLSX', 'xlsx', 'X'),
];

// happy path and collision naming at the group folder root
[$s, $t] = scenario();
$r = $s->create('alice', $c, 'docx', 'Agenda');
$out['create'] = ['name' => $r['name'], 'path' => $r['path'], 'url' => $r['url'], 'created' => $t->created];
[$s] = scenario(['existing' => ['Agenda.docx']]);
$out['collision'] = $s->create('alice', $c, 'docx', 'Agenda')['name'];
[$s] = scenario(['existing' => ['Agenda.docx', 'Agenda (2).docx']]);
$out['collision3'] = $s->create('alice', $c, 'docx', 'Agenda')['name'];
foreach (['docx', 'xlsx', 'pptx', 'odg', 'md', 'txt'] as $ty) {
    [$s] = scenario(); $out['default_' . $ty] = $s->create('alice', $c, $ty, '')['name'];
}

// in a subfolder (Files - Folders "Create New File"): an existing one, a missing one that
// gets created, and paths that would leave the project folder
[$s, $t, $m] = scenario();
$docs = $m->children['Docs'] = new FakeFolder('Docs', true); $t->docs = $docs;
$r = $s->create('alice', $c, 'docx', 'Minutes', 'Docs/');
$out['subdir_docx'] = ['path' => $r['path'], 'url' => $r['url'], 'created' => $t->created, 'inDocs' => isset($docs->children['Minutes.docx'])];
[$s, $t, $m] = scenario();
$r = $s->create('alice', $c, 'md', 'Notes', 'New/Deeper');
$out['subdir_md_new'] = ['path' => $r['path'], 'made' => isset($m->children['New']->children['Deeper']->children['Notes.md'])];
$out['subdir_bad'] = [];
foreach (['../x', 'Docs/..', 'a//b', '.hidden', 'a\\b'] as $bad) {
    [$s] = scenario(); $out['subdir_bad'][] = code(fn() => $s->create('alice', $c, 'md', 'x', $bad));
}
[$s, $t, $m] = scenario(['existing' => ['Plan.txt']]);
$out['subdir_is_file'] = code(fn() => $s->create('alice', $c, 'md', 'x', 'Plan.txt'));

// ODF drawing goes through the Office template path; md/txt are plain empty files
// that need neither richdocuments nor a WOPI URL.
[$s, $t] = scenario(); $r = $s->create('alice', $c, 'odg', 'Map'); $out['odg'] = [$r['name'], $t->created];
[$s, $t, $m] = scenario(['enabled' => false, 'wopi' => '']);
$r = $s->create('alice', $c, 'md', 'Notes');
$out['md_no_office'] = [$r['name'], $r['type'], $t->created, $m->newFiles];
$r = $s->create('alice', $c, 'txt', 'Todo.txt'); $out['txt_no_office'] = $r['name'];
[$s] = scenario(['enabled' => false, 'wopi' => '']); $out['docx_no_office'] = code(fn() => $s->create('alice', $c, 'docx', 'x'));
[$s] = scenario(['mountCreatable' => false]); $out['md_readonly'] = code(fn() => $s->create('bob', $c, 'md', 'x'));
$out['type_for_mime'] = [
    DocumentsService::typeForMime('application/vnd.oasis.opendocument.graphics'),
    DocumentsService::typeForMime('text/markdown'),
    DocumentsService::typeForMime('application/vnd.oasis.opendocument.text'),
];

// errors
[$s] = scenario(); $out['invalid_type'] = code(fn() => $s->create('alice', $c, 'exe', 'x'));
[$s] = scenario(['enabled' => false]); $out['richdocuments_disabled'] = code(fn() => $s->create('alice', $c, 'docx', 'x'));
[$s] = scenario(['wopi' => '']); $out['no_wopi'] = code(fn() => $s->create('alice', $c, 'docx', 'x'));
[$s] = scenario(['fid' => null]); $out['no_group_folder'] = code(fn() => $s->create('alice', $c, 'docx', 'x'));
[$s] = scenario(['storageId' => 'home::alice']); $out['shadowed_mount'] = code(fn() => $s->create('alice', $c, 'docx', 'x'));
[$s] = scenario(['mountCreatable' => false]); $out['readonly_no_documents'] = code(fn() => $s->create('bob', $c, 'docx', 'x'));
[$s] = scenario(['tplThrow' => true]); $out['template_denied'] = code(fn() => $s->create('bob', $c, 'docx', 'x'));
[$s, , $m] = scenario(); $m->children['Docs'] = new FakeFile('Docs', 1);
$out['docs_is_file'] = code(fn() => $s->create('alice', $c, 'docx', 'x'));

// explorer meta
[$s] = scenario(); $e = $s->explorer('alice', $c);
$out['explorer'] = $e;
[$s] = scenario(['fid' => null]); $out['explorer_no_folder'] = code(fn() => $s->explorer('carol', $c));
[$s] = scenario(['storageId' => 'home::x']); $out['explorer_shadowed'] = code(fn() => $s->explorer('carol', $c));

// 0-byte fallback
$dir = sys_get_temp_dir() . '/ph-tpl-' . getmypid(); @mkdir($dir . '/emptyTemplates', 0777, true);
file_put_contents($dir . '/emptyTemplates/template.docx', 'PKDOCX');
[$s] = scenario(['size' => 0, 'tplDir' => $dir]);
$r = $s->create('alice', $c, 'docx', 'Zero'); $out['zero_fallback_ok'] = $r['name'];
[$s, $t] = scenario(['size' => 0, 'tplDir' => $dir]);
$s->create('alice', $c, 'docx', 'Zero'); $out['zero_fallback_size'] = $t->docs->children['Zero.docx']->size;
[$s, $t] = scenario(['size' => 0, 'tplDir' => $dir]);
$out['zero_fallback_missing_template'] = code(fn() => $s->create('alice', $c, 'xlsx', 'Zero'));
$out['zero_fallback_deleted'] = $t->docs->children['Zero.xlsx']->deleted;

// controller
class Access extends ProjectAccessService {
    public function __construct(public bool $member) {}
    public function requireMember(string $uid, int $id): array { if (!$this->member) throw new NotMemberException('no'); return ['id' => $id, 'name' => 'Team']; }
}
class Svc extends DocumentsService {
    public int $calls = 0; public function __construct(public ?string $err) {}
    public function create(string $u, array $c, string $t, ?string $n, string $d = ''): array { $this->calls++; if ($this->err) throw new DocumentsException($this->err); return ['fileId' => 1]; }
    public function recent(string $u, array $c, int $l = 5): array { $this->calls++; return ['recent' => []]; }
    public function explorer(string $u, array $c): array { $this->calls++; if ($this->err) throw new DocumentsException($this->err); return ['mount' => 'Team']; }
}
function ctl(?string $uid, bool $member, ?string $err = null): array {
    $svc = new Svc($err);
    return [new DocumentsController('projecthub', new class implements \OCP\IRequest {}, new Access($member), $svc, new FakeLog, $uid), $svc];
}
[$k, $sv] = ctl('carol', false); $out['ctl_nonmember_create'] = [$k->create(3, 'docx', 'x')->status, $sv->calls];
[$k, $sv] = ctl('carol', false); $out['ctl_nonmember_explorer'] = [$k->explorer(3)->status, $sv->calls];
[$k, $sv] = ctl('carol', false); $out['ctl_nonmember_index'] = [$k->index(3)->status, $sv->calls];
[$k] = ctl(null, true); $out['ctl_anon'] = $k->create(3, 'docx', 'x')->status;
[$k] = ctl('alice', true); $out['ctl_ok'] = [$k->create(3, 'docx', 'x')->status, $k->index(3)->status, $k->explorer(3)->status];
foreach (['forbidden', 'office_unavailable', 'invalid_name', 'invalid_type', 'no_folder', 'create_failed'] as $e) {
    [$k] = ctl('alice', true, $e); $r = $k->create(3, 'docx', 'x'); $out['ctl_' . $e] = [$r->status, $r->data['error']];
}
echo json_encode($out, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
}
