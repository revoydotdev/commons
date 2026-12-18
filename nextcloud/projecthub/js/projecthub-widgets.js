/**
 * Project Hub v1.7.0
 *  - On /apps/collectives/*: the inline groupfolder file browser on the
 *    "Docs & Files" page. Nothing else: Collectives' own page tree, landing
 *    page and sidebar are left alone (the Vue project home at
 *    /apps/projecthub/p/{id} is the hub), styled only by projecthub.css.
 *  - On /apps/projecthub/:   wires card click -> POST /apps/projecthub/visit/{id}
 *    so the per-collective "unread" badge resets on next visit, plus pins.
 */
(function() {
    'use strict';

    if (window.__projecthub_v170) return;
    window.__projecthub_v170 = true;

    var NC_BASE = '/cloud';
    try { if (typeof OC !== 'undefined' && OC.getRootPath) NC_BASE = OC.getRootPath(); } catch(e) {}

    function getToken() { try { return OC.requestToken; } catch(e) { return ''; } }
    function getUser() { try { return OC.getCurrentUser().uid; } catch(e) { return null; } }

    /* ── WebDAV ── */

    function fetchFolder(webdavPath) {
        var user = getUser();
        if (!user) return Promise.resolve([]);
        var encoded = webdavPath.split('/').map(encodeURIComponent).join('/');
        var url = NC_BASE + '/remote.php/dav/files/' + encodeURIComponent(user) + '/' + encoded;

        return fetch(url, {
            method: 'PROPFIND',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/xml',
                'Depth': '1',
                'requesttoken': getToken(),
                'OCS-APIRequest': 'true'
            },
            body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">' +
                  '<d:prop><d:displayname/><d:getcontenttype/><d:getcontentlength/>' +
                  '<d:getlastmodified/><d:resourcetype/><oc:size/>' +
                  '<oc:fileid/></d:prop></d:propfind>'
        })
        .then(function(r) {
            if (r.status === 404 || r.status === 403) return null; // no such folder for this user
            return (r.status >= 200 && r.status < 300) ? r.text() : '';
        })
        .then(function(xml) {
            if (xml === null) return null;
            if (!xml) return [];
            var doc = new DOMParser().parseFromString(xml, 'application/xml');
            var items = [];
            doc.querySelectorAll('response').forEach(function(r, i) {
                if (i === 0) return;
                var t = function(tag) { var e = r.querySelector(tag); return e ? e.textContent : ''; };
                var name = t('displayname') ||
                    decodeURIComponent((t('href') || '').split('/').filter(Boolean).pop() || '');
                if (name.startsWith('.')) return;
                var isDir = r.querySelector('resourcetype collection') !== null;
                var sz = r.querySelector('getcontentlength') || r.querySelector('size');
                items.push({ name: name, isFolder: isDir,
                    fileId: t('fileid') || '',
                    size: sz ? parseInt(sz.textContent) || 0 : 0,
                    lastmod: t('getlastmodified') });
            });
            // Sort: folders first, then alpha
            items.sort(function(a, b) {
                if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
                return a.name.localeCompare(b.name);
            });
            return items;
        })
        .catch(function(e) { console.error('[ProjectHub] PROPFIND failed:', e); return []; });
    }

    /* ── Formatting ── */

    function fmtSize(b) {
        if (!b) return '';
        var u = ['B','KB','MB','GB'], i = Math.floor(Math.log(b) / Math.log(1024));
        return (b / Math.pow(1024, i)).toFixed(i ? 1 : 0) + ' ' + u[i];
    }
    function fmtDate(s) {
        if (!s) return '';
        return new Date(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    }
    // Returns the modifier for the mask icon (css/projecthub.css .phfb-icon--*).
    function fileIcon(item) {
        if (item.isFolder) return 'folder';
        var ext = (item.name.split('.').pop() || '').toLowerCase();
        var m = {
            pdf: 'pdf',
            doc: 'document', docx: 'document', odt: 'document', txt: 'document', md: 'document',
            xls: 'spreadsheet', xlsx: 'spreadsheet', ods: 'spreadsheet', csv: 'spreadsheet',
            ppt: 'presentation', pptx: 'presentation', odp: 'presentation',
            png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', svg: 'image', webp: 'image',
            mp4: 'video', mov: 'video', mkv: 'video', webm: 'video',
            mp3: 'audio', wav: 'audio', flac: 'audio', ogg: 'audio', m4a: 'audio',
            zip: 'archive', tar: 'archive', gz: 'archive'
        };
        return m[ext] || 'file';
    }
    function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

    /* ── URL-based collective resolution ── */

    var collectiveCache = Object.create(null);

    function parseCollectiveIdFromUrl() {
        var m = location.pathname.match(/\/apps\/collectives\/([^\/]+)\//);
        if (!m) return null;
        var slug = m[1];
        var dash = slug.lastIndexOf('-');
        if (dash === -1) return null;
        var id = parseInt(slug.substring(dash + 1), 10);
        if (!isFinite(id)) return null;
        return { id: id, slug: slug.substring(0, dash) };
    }

    // The groupfolder behind a collective carries the collective's name. Read
    // it from the OCS collectives list (one request per page load, cached);
    // fall back to the URL slug when the list is unavailable.
    function resolveCollectiveName(parsed) {
        if (collectiveCache[parsed.id]) return Promise.resolve(collectiveCache[parsed.id]);
        var fallback = parsed.slug.replace(/-/g, ' ');
        var url = NC_BASE + '/ocs/v2.php/apps/collectives/api/v1.0/collectives?format=json';
        return fetch(url, {
            credentials: 'same-origin',
            headers: { 'Accept': 'application/json', 'OCS-APIRequest': 'true', 'requesttoken': getToken() }
        }).then(function(r) { return r.ok ? r.json() : null; })
          .then(function(json) {
              var list = json && json.ocs && json.ocs.data && json.ocs.data.collectives;
              var name = fallback;
              (list || []).forEach(function(c) { if (c && c.id === parsed.id && c.name) name = c.name; });
              collectiveCache[parsed.id] = name;
              return name;
          })
          .catch(function() { collectiveCache[parsed.id] = fallback; return fallback; });
    }

    // A collective's top-level "Docs & Files" page. The URL slug is NOT a
    // reliable signal: pages created through Collectives' importer get a
    // "<Title>-<fileId>" slug ("Docs-Files-26245"), only legacy flat files keep
    // the literal "Docs & Files". So also accept the rendered page title.
    function isDocsAndFilesPage() {
        var path;
        try { path = decodeURIComponent(location.pathname); } catch(e) { path = location.pathname; }
        if (path.indexOf('Docs & Files') !== -1) return true;
        var m = path.match(/\/apps\/collectives\/[^\/]+\/([^\/]+)\/?$/);
        if (!m) return false;
        if (/^Docs-Files(-\d+)?$/.test(m[1])) return true;
        var t = document.querySelector('.page-title-container .page-title');
        var text = t ? (t.value || t.textContent || '') : '';
        return /^\s*Docs\s*&\s*Files\s*$/i.test(text);
    }

    /* ── Widget rendering with drill-in ── */

    // Module-level state for the active widget
    var widget = null;            // root container element
    var rootName = null;          // groupfolder display name (also breadcrumb root)
    var subPath = [];             // segments below the root, e.g. ['Recordings', 'Example Speaker']

    function joinPath(parts) { return parts.join('/'); }

    function currentDir() {
        return '/' + [rootName].concat(subPath).map(encodeURIComponent).join('/');
    }

    function filesAppLink() {
        // NOTE: no trailing slash after "files" — the Files router treats
        // "/files/?dir=..." as an empty fileId segment and returns 404.
        return NC_BASE + '/apps/files/files?dir=' + currentDir();
    }

    function fileViewLink(fileName, fileId) {
        // Modern Files route: /apps/files/files/{fileId}?dir=...&openfile=true.
        // Without a fileId we can still land the user in the right folder,
        // which is far better than the 404 the legacy link produced.
        if (!fileId) return filesAppLink();
        return NC_BASE + '/apps/files/files/' + encodeURIComponent(fileId) +
               '?dir=' + currentDir() + '&openfile=true';
    }

    function buildBreadcrumb() {
        var html = '';
        // Root crumb
        if (subPath.length === 0) {
            html += '<span class="phfb-crumb phfb-crumb-current"><span class="phfb-crumb-icon" aria-hidden="true"></span>' + esc(rootName) + '</span>';
        } else {
            html += '<a href="#" class="phfb-crumb" data-depth="0"><span class="phfb-crumb-icon" aria-hidden="true"></span>' + esc(rootName) + '</a>';
        }
        for (var i = 0; i < subPath.length; i++) {
            html += '<span class="phfb-crumb-sep">›</span>';
            if (i === subPath.length - 1) {
                html += '<span class="phfb-crumb phfb-crumb-current">' + esc(subPath[i]) + '</span>';
            } else {
                html += '<a href="#" class="phfb-crumb" data-depth="' + (i + 1) + '">' + esc(subPath[i]) + '</a>';
            }
        }
        return html;
    }

    function renderListing(items) {
        if (!widget) return;

        var rows = '';
        if (items.length === 0) {
            rows = '<div class="phfb-empty">No files in this folder yet.</div>';
        } else {
            items.forEach(function(f) {
                var isF = f.isFolder;
                rows +=
                    '<a class="phfb-row' + (isF ? ' phfb-folder' : '') + '"' +
                    (isF ? ' data-folder="' + esc(f.name) + '" href="#"' : ' href="' + esc(fileViewLink(f.name, f.fileId)) + '" target="_blank"') +
                    '>' +
                    '<span class="phfb-icon phfb-icon--' + fileIcon(f) + (isF ? '' : ' phfb-icon--file') + '" aria-hidden="true"></span>' +
                    '<span class="phfb-name">' + esc(f.name) + '</span>' +
                    '<span class="phfb-size">' + fmtSize(f.size) + '</span>' +
                    '<span class="phfb-date">' + fmtDate(f.lastmod) + '</span>' +
                    '</a>';
            });
        }

        widget.innerHTML =
            '<div class="phfb-head">' +
                '<div class="phfb-crumbs">' + buildBreadcrumb() + '</div>' +
                '<a href="' + esc(filesAppLink()) + '" target="_blank" class="phfb-link">Open in Files ↗</a>' +
            '</div>' +
            '<div class="phfb-list">' + rows + '</div>';

        // Wire up folder rows
        widget.querySelectorAll('.phfb-row[data-folder]').forEach(function(el) {
            el.addEventListener('click', function(ev) {
                ev.preventDefault();
                subPath.push(el.getAttribute('data-folder'));
                navigate();
            });
        });
        // Wire up breadcrumbs
        widget.querySelectorAll('.phfb-crumb[data-depth]').forEach(function(el) {
            el.addEventListener('click', function(ev) {
                ev.preventDefault();
                var depth = parseInt(el.getAttribute('data-depth'), 10);
                subPath = subPath.slice(0, depth);
                navigate();
            });
        });
    }

    // Sized placeholder: a head bar plus a few rows, so the box has its final
    // height in the first frame and nothing jumps when the listing arrives.
    function skeletonHtml() {
        var rows = '';
        for (var i = 0; i < 5; i++) rows += '<div class="phfb-skel-row"><span class="phfb-skel-dot"></span><span class="phfb-skel-bar"></span></div>';
        return '<div class="phfb-head"><div class="phfb-skel-crumb"></div></div>' +
               '<div class="phfb-list" aria-busy="true" aria-label="Loading files">' + rows + '</div>';
    }

    // The collective has no group folder (or the user cannot see it).
    function renderNoFolder() {
        if (!widget) return;
        widget.innerHTML =
            '<div class="phfb-empty phfb-nofolder">' +
                '<span class="phfb-nofolder-icon" aria-hidden="true"></span>' +
                '<strong>No shared folder yet</strong>' +
                '<span>Ask a project admin to set up this group\u2019s shared folder, and its files will appear here.</span>' +
            '</div>';
    }

    function showLoading() {
        if (!widget) return;
        widget.innerHTML = skeletonHtml();
    }

    function navigate() {
        showLoading();
        var path = joinPath([rootName].concat(subPath));
        fetchFolder(path).then(function(items) {
            if (items === null && subPath.length === 0) renderNoFolder();
            else renderListing(items || []);
        });
    }

    function process() {
        if (state !== 'idle') return;
        if (document.getElementById('projecthub-file-browser')) { state = 'done'; return; }
        if (!isDocsAndFilesPage()) return;

        var parsed = parseCollectiveIdFromUrl();
        if (!parsed) return;

        // The editor body is replaced by the browser. Swap them in the same
        // frame, before the (async) name lookup, so nothing paints twice.
        var editorWrapper = document.querySelector('.text-editor__wrapper');
        if (!editorWrapper || !editorWrapper.parentNode) return;

        state = 'fetching';
        widget = document.createElement('div');
        widget.id = 'projecthub-file-browser';
        widget.innerHTML = skeletonHtml();
        // Sit in the title's column (same left edge), else just above the editor.
        var titleBar = document.querySelector('.page-title-container');
        if (titleBar && titleBar.parentNode) {
            titleBar.insertAdjacentElement('afterend', widget);
        } else {
            editorWrapper.parentNode.insertBefore(widget, editorWrapper);
        }
        // The wrapper sits outside .ProseMirror, so hiding it does not touch
        // the editor's document model. projecthub.css hides [data-ph-hide].
        editorWrapper.setAttribute('data-ph-hide', '1');

        resolveCollectiveName(parsed).then(function(name) {
            rootName = name;
            subPath = [];
            navigate();
            state = 'done';
        }).catch(function(e) {
            console.warn('[ProjectHub]', e);
            state = 'idle';
        });
    }

    /* ── Lifecycle ── */

    var state = 'idle'; // idle | fetching | done

    function tryProcess(n) {
        if (n <= 0 || state === 'done') return;
        process();
        if (state !== 'done') setTimeout(function() { tryProcess(n - 1); }, 400);
    }

    function onPageChange() {
        var old = document.getElementById('projecthub-file-browser');
        if (old) old.remove();
        var wrapper = document.querySelector('.text-editor__wrapper[data-ph-hide]');
        if (wrapper) wrapper.removeAttribute('data-ph-hide');
        widget = null;
        rootName = null;
        subPath = [];
        state = 'idle';
        setTimeout(function() { tryProcess(25); }, 250);
    }

    /* Page tree: collapse Collectives' left navigation on load, via the same
       toggle-navigation event NC's own toggle uses, so the toggle keeps working.
       Re-applied after route changes unless the user opened it themselves. */
    var treeUserOpened = false;
    var treeTries = 0;

    function collapseTree() {
        if (treeUserOpened || window.innerWidth <= 768) return; // NC collapses on phones itself
        var bus = window._nc_event_bus;
        if (bus && typeof bus.emit === 'function' && document.querySelector('.app-navigation')) {
            bus.emit('toggle-navigation', { open: false });
            treeTries = 0;
            return;
        }
        treeTries += 1;
        if (treeTries < 40) setTimeout(collapseTree, 250);
    }

    function initCollectives() {
        document.addEventListener('click', function(ev) {
            if (ev.target.closest && ev.target.closest('.app-navigation-toggle')) treeUserOpened = true;
        }, true);
        collapseTree();
        tryProcess(25);

        // Collectives is a SPA: re-run when the route changes. One check per frame.
        var lastUrl = location.href;
        function check() {
            if (state === 'done' && widget && !document.contains(widget) && isDocsAndFilesPage()) {
                onPageChange();
                return;
            }
            if (location.href !== lastUrl) {
                lastUrl = location.href;
                onPageChange();
                collapseTree();
            }
        }
        var queued = false;
        function schedule() {
            if (queued) return;
            queued = true;
            var run = function() { queued = false; check(); };
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else setTimeout(run, 16);
        }
        new MutationObserver(schedule).observe(document.getElementById('content') || document.body, { childList: true, subtree: true });
        window.addEventListener('popstate', schedule);
        window.addEventListener('ph:navigate', schedule);
    }

    /* ── Project Hub landing page: card-click → mark visit ── */

    function initProjectHub() {
        var root = document.getElementById('projecthub-app');
        if (!root) return;

        root.addEventListener('click', function(ev) {
            var pin = ev.target.closest('.ph-pin[data-ready]');
            if (pin) {
                ev.preventDefault();
                ev.stopPropagation();
                togglePin(pin);
                return;
            }

            var card = ev.target.closest('.ph-card[data-id]');
            if (!card) return;
            var id = parseInt(card.getAttribute('data-id'), 10);
            if (!isFinite(id)) return;

            // Fire-and-forget; do not block navigation.
            try {
                fetch(NC_BASE + '/index.php/apps/projecthub/visit/' + id, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        'requesttoken': getToken(),
                        'OCS-APIRequest': 'true',
                        'Accept': 'application/json'
                    },
                    keepalive: true
                });
            } catch (e) { /* ignore */ }
        }, true);

        root.querySelectorAll('.ph-pin').forEach(function(pin) {
            pin.setAttribute('data-ready', 'true');
        });

        // Grid / list layout toggle, remembered per browser (a convenience only:
        // storage can be unavailable, and the page then just starts in grid).
        var LAYOUT_KEY = 'projecthub.homeLayout';
        function applyLayout(layout) {
            var list = layout === 'list';
            root.classList.toggle('ph-layout-list', list);
            root.querySelectorAll('.ph-layout-btn').forEach(function(btn) {
                btn.setAttribute('aria-pressed', btn.getAttribute('data-layout') === (list ? 'list' : 'grid') ? 'true' : 'false');
            });
        }
        try { applyLayout(window.localStorage.getItem(LAYOUT_KEY) || 'grid'); } catch (e) { applyLayout('grid'); }
        root.querySelectorAll('.ph-layout-btn').forEach(function(btn) {
            btn.addEventListener('click', function() {
                var layout = btn.getAttribute('data-layout') === 'list' ? 'list' : 'grid';
                applyLayout(layout);
                try { window.localStorage.setItem(LAYOUT_KEY, layout); } catch (e) { /* ignore */ }
            });
        });

        // The dock lists pinned groups only: add a copy of the card on pin,
        // drop it on unpin, and hide the whole section when nothing is left.
        function syncDock(id, pinned) {
            var dock = root.querySelector('.ph-cards-dock');
            if (!dock) return;
            var existing = dock.querySelector('.ph-card[data-id="' + id + '"]');
            if (pinned && !existing) {
                var source = root.querySelector('.ph-card[data-id="' + id + '"]');
                if (source) {
                    var copy = source.cloneNode(true);
                    var copyPin = copy.querySelector('.ph-pin');
                    if (copyPin) copyPin.disabled = false;
                    var name = copy.getAttribute('data-name') || '';
                    var after = Array.prototype.find.call(dock.children, function(li) {
                        return (li.getAttribute('data-name') || '') > name;
                    });
                    dock.insertBefore(copy, after || null);
                }
            } else if (!pinned && existing) {
                existing.remove();
            }
            var section = dock.closest('.ph-dock');
            if (section) section.hidden = dock.children.length === 0;
        }

        function togglePin(pin) {
            if (pin.disabled) return;
            var card = pin.closest('.ph-card[data-id]');
            if (!card) return;
            var id = parseInt(card.getAttribute('data-id'), 10);
            if (!isFinite(id)) return;
            var next = pin.getAttribute('aria-pressed') !== 'true';
            pin.disabled = true;

            fetch(NC_BASE + '/index.php/apps/projecthub/pin/' + id, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'requesttoken': getToken(),
                    'OCS-APIRequest': 'true',
                    'Accept': 'application/json',
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ pinned: next })
            }).then(function(response) {
                if (!response.ok) throw new Error('Pin update failed (' + response.status + ')');
                root.querySelectorAll('.ph-card[data-id="' + id + '"] .ph-pin').forEach(function(peer) {
                    peer.classList.toggle('is-pinned', next);
                    peer.setAttribute('aria-pressed', next ? 'true' : 'false');
                    peer.setAttribute('aria-label', (next ? 'Unpin ' : 'Pin ') +
                        (peer.closest('.ph-card').querySelector('.ph-name').textContent || 'group') +
                        (next ? ' from Top of Home Page' : ' to Top of Home Page'));
                    peer.title = next ? 'Unpin from Top of Home Page' : 'Pin to Top of Home Page';
                });
                syncDock(id, next);
            }).catch(function(error) {
                console.error('[ProjectHub]', error);
                if (typeof OC !== 'undefined' && OC.Notification) {
                    OC.Notification.showTemporary('Could not update this group pin.');
                }
            }).finally(function() {
                pin.disabled = false;
            });
        }
    }

    /* ── Calendar (home page, above the group list) ──
     * A port of the member portal's meeting calendar (BasecampCalendar.tsx): same
     * wording, month grid, chips, "+N more", day and event dialogs, plus an
     * "Upcoming Meetings" list on the right. Same-origin read of the portal's
     * /api/member/calendar. The portal's accessToken cookie is Path=/ SameSite=Strict
     * on the shared parent domain, so an in-page fetch from /cloud carries it.
     * No secret reaches the page. Times are the browser's local time, as in the portal. */
    var CAL_MAX_UPCOMING = 5;
    var CAL_MAX_VISIBLE = 2;           // chips per cell incl. the "+N more" slot (portal: embedded)
    var CAL_PAST_DAYS = 30;
    var CAL_FUTURE_DAYS = 120;
    var CAL_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    var CAL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var CAL_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    var SVG_NS = 'http://www.w3.org/2000/svg';
    var ICONS = {
        left: 'M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z',
        right: 'M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z',
        event: 'M17 12h-5v5h5v-5zM16 1v2H8V1H6v2H5c-1.11 0-1.99.9-1.99 2L3 19c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2h-1V1h-2zm3 18H5V8h14v11z',
        refresh: 'M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
        back: 'M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z',
        open: 'M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z'
    };

    function calEl(tag, cls, text) {
        var el = document.createElement(tag);
        if (cls) el.className = cls;
        if (text != null) el.textContent = text;
        return el;
    }

    function calIcon(name) {
        var svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', '20'); svg.setAttribute('height', '20');
        svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'ph-cal-icon');
        var path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', ICONS[name]);
        path.setAttribute('fill', 'currentColor');
        svg.appendChild(path);
        return svg;
    }

    function pad2(n) { return (n < 10 ? '0' : '') + n; }
    function dayKey(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
    function evStart(ev) { return new Date(ev.startsAt); }
    /** "3:00pm" (portal: dayjs 'h:mma'). */
    function fmtTime(d) { return (d.getHours() % 12 || 12) + ':' + pad2(d.getMinutes()) + (d.getHours() < 12 ? 'am' : 'pm'); }
    /** "Tuesday, 3 March 2026" (portal: dayjs 'dddd, D MMMM YYYY'). */
    function fmtLongDate(d) { return CAL_DAYS[d.getDay()] + ', ' + d.getDate() + ' ' + CAL_MONTHS[d.getMonth()] + ' ' + d.getFullYear(); }

    function formatWhen(ev) {
        if (ev.allDay) return 'All day';
        var s = evStart(ev), e = ev.endsAt ? new Date(ev.endsAt) : null;
        return e && !isNaN(e) && e > s ? fmtTime(s) + ' – ' + fmtTime(e) : fmtTime(s);
    }

    function safeColor(c) { return /^#[0-9a-fA-F]{6}$/.test(String(c || '')) ? String(c) : ''; }

    /** Pure: upcoming, sorted, capped list. */
    function selectUpcoming(events, now) {
        var list = [];
        (events || []).forEach(function(ev) {
            if (!ev || !ev.startsAt) return;
            var start = Date.parse(ev.startsAt);
            var end = ev.endsAt ? Date.parse(ev.endsAt) : start;
            if (isNaN(start)) return;
            if ((isNaN(end) ? start : end) < now) return;
            list.push({ ev: ev, start: start });
        });
        list.sort(function(a, b) { return a.start - b.start; });
        return list.slice(0, CAL_MAX_UPCOMING).map(function(x) { return x.ev; });
    }

    /** Pure: 6 weeks of 7 days starting on the Sunday on/before the 1st (portal grid). */
    function monthWeeks(y, m) {
        var start = new Date(y, m, 1);
        start.setDate(1 - start.getDay());
        var weeks = [];
        for (var w = 0; w < 6; w++) {
            var wk = [];
            for (var i = 0; i < 7; i++) wk.push(new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + i));
            weeks.push(wk);
        }
        return weeks;
    }

    function collectiveUrl(ev) {
        return ev.projectName ? '/cloud/apps/collectives/' + encodeURIComponent(ev.projectName) : '';
    }

    function calButton(cls, label, onClick) {
        var b = calEl('button', cls);
        b.type = 'button';
        if (label) b.setAttribute('aria-label', label);
        if (onClick) b.addEventListener('click', onClick);
        return b;
    }

    function eventChip(ev, open) {
        var b = calButton('ph-cal-chip', null, function() { open(ev); });
        var c = safeColor(ev.color);
        if (c) { b.style.borderLeftColor = c; b.style.background = c + '14'; }
        if (!ev.allDay) b.appendChild(calEl('span', 'ph-cal-chip-time', fmtTime(evStart(ev)) + ' '));
        b.appendChild(document.createTextNode(String(ev.title || 'Meeting')));
        return b;
    }

    function renderCalendar(body, events, open) {
        body.textContent = '';
        body.removeAttribute('aria-busy');
        if (!events.length) {
            body.appendChild(calEl('p', 'ph-cal-empty', 'No upcoming meetings are scheduled.'));
            return;
        }
        var lastKey = null, list = null;
        events.forEach(function(ev) {
            var d = evStart(ev), key = dayKey(d);
            if (key !== lastKey) {
                lastKey = key;
                var day = calEl('div', 'ph-cal-day');
                day.appendChild(calEl('h4', 'ph-cal-date', fmtLongDate(d)));
                list = calEl('ul', 'ph-cal-events');
                day.appendChild(list);
                body.appendChild(day);
            }
            var li = calEl('li', 'ph-cal-event');
            var dot = calEl('span', 'ph-cal-dot');
            var c = safeColor(ev.color);
            if (c) dot.style.background = c;
            dot.setAttribute('aria-hidden', 'true');
            li.appendChild(dot);
            li.appendChild(calEl('span', 'ph-cal-time', formatWhen(ev)));
            var main = calEl('span', 'ph-cal-main');
            var t = calButton('ph-cal-title', null, function() { open(ev); });
            t.textContent = String(ev.title || 'Meeting');
            main.appendChild(t);
            if (ev.projectName) main.appendChild(calEl('span', 'ph-cal-meta', ev.projectName));
            li.appendChild(main);
            list.appendChild(li);
        });
    }

    /* Shown only after a silent refresh also failed, i.e. the portal session
     * really is gone (the 15-minute accessToken cookie expires on its own, so a
     * 401 alone does NOT mean signed out). The link goes to the portal login, not
     * /member (which for a refreshable session is just the portal home), and
     * leaves the current page in the single-use commons_sso_return cookie that the
     * login page already honours, so signing in returns here. */
    function stashReturnTarget() {
        try {
            var here = window.location.pathname + window.location.search;
            var orgDomain = window.location.hostname.replace(/^www\./, '');
            document.cookie = 'commons_sso_return=' + encodeURIComponent(here)
                + '; Domain=.' + orgDomain + '; Path=/; Max-Age=600; Secure; SameSite=Lax';
        } catch (e) { /* the link still works, it just lands on the portal home */ }
    }

    function renderCalendarSignIn(body) {
        body.textContent = '';
        body.removeAttribute('aria-busy');
        var p = calEl('p', 'ph-cal-empty');
        p.appendChild(document.createTextNode('Your member portal session has ended, so meetings can\u2019t load. '));
        var a = calEl('a', 'ph-cal-signin', 'Sign in again to see upcoming meetings');
        a.href = '/login?resume=sso';
        a.addEventListener('click', stashReturnTarget);
        p.appendChild(a);
        p.appendChild(document.createTextNode('. You\u2019ll come back to this page.'));
        body.appendChild(p);
    }

    /** Silent refresh, as the portal SPA does (api.ts refreshAccessTokenShared). True if a new accessToken cookie was issued. */
    function refreshPortalSession() {
        return fetch('/api/auth/refresh-token', {
            method: 'POST',
            credentials: 'include',
            cache: 'no-store',
            headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
        }).then(function(r) {
            if (!r.ok) return false;
            return r.json().then(function(d) { return !!d && d.authenticated !== false && d.success !== false; },
                function() { return false; });
        }).catch(function() { return false; });
    }

    /** GET with one silent refresh + retry on 401. Resolves to the final Response. */
    function fetchPortal(url) {
        var opts = { credentials: 'include', headers: { 'Accept': 'application/json' } };
        return fetch(url, opts).then(function(r) {
            if (r.status !== 401) return r;
            return refreshPortalSession().then(function(ok) { return ok ? fetch(url, opts) : r; });
        });
    }

    function initMemberCalendar() {
        var section = document.getElementById('ph-calendar');
        if (!section) return;
        var body = section.querySelector('[data-ph-cal-body]');
        var main = section.querySelector('[data-ph-cal-month]');
        if (!body || !main || typeof fetch !== 'function') { section.hidden = true; return; }
        var now = new Date();
        var st = {
            cursor: new Date(now.getFullYear(), now.getMonth(), 1),
            events: [], byDay: {}, loading: true, error: '', dayView: null, detail: null
        };
        var dlg = calEl('dialog', 'ph-cal-dialog');
        dlg.setAttribute('aria-label', 'Meeting details');
        section.appendChild(dlg);

        function index() {
            st.byDay = {};
            st.events.forEach(function(ev) {
                var k = dayKey(evStart(ev));
                (st.byDay[k] = st.byDay[k] || []).push(ev);
            });
            Object.keys(st.byDay).forEach(function(k) { st.byDay[k].sort(function(a, b) { return evStart(a) - evStart(b); }); });
        }

        function closeModal() {
            st.dayView = null; st.detail = null;
            if (dlg.close) { try { dlg.close(); } catch (e) { dlg.removeAttribute('open'); } } else dlg.removeAttribute('open');
        }
        function openDetail(ev) { st.detail = ev; renderDialog(); }
        function openDay(day) { st.dayView = day; st.detail = null; renderDialog(); }

        function renderDialog() {
            dlg.textContent = '';
            if (st.detail) {
                var ev = st.detail;
                var head = calEl('div', 'ph-cal-dlg-head');
                if (st.dayView) {
                    var back = calButton('ph-cal-icon-btn', 'Back to day', function() { st.detail = null; renderDialog(); });
                    back.appendChild(calIcon('back'));
                    head.appendChild(back);
                }
                var titleBox = calEl('div', 'ph-cal-dlg-titlebox');
                titleBox.appendChild(calEl('div', 'ph-cal-dlg-title', String(ev.title || 'Meeting')));
                if (ev.projectName) {
                    var chip = calEl('span', 'ph-cal-dlg-chip', ev.projectName);
                    var c = safeColor(ev.color);
                    if (c) chip.style.background = c + '22';
                    titleBox.appendChild(chip);
                }
                head.appendChild(titleBox);
                dlg.appendChild(head);
                var content = calEl('div', 'ph-cal-dlg-body');
                content.appendChild(calEl('p', 'ph-cal-dlg-date', fmtLongDate(evStart(ev))));
                content.appendChild(calEl('p', 'ph-cal-dlg-text', formatWhen(ev)));
                if (ev.location) content.appendChild(calEl('p', 'ph-cal-dlg-text', String(ev.location)));
                if (ev.description) content.appendChild(calEl('p', 'ph-cal-dlg-text ph-cal-dlg-pre', String(ev.description)));
                if (ev.participants && ev.participants.length) {
                    content.appendChild(calEl('div', 'ph-cal-dlg-overline', 'Participants'));
                    content.appendChild(calEl('p', 'ph-cal-dlg-text', ev.participants.join(', ')));
                }
                dlg.appendChild(content);
            } else if (st.dayView) {
                dlg.appendChild(calEl('div', 'ph-cal-dlg-title ph-cal-dlg-daytitle', fmtLongDate(st.dayView)));
                var list = calEl('div', 'ph-cal-dlg-list');
                (st.byDay[dayKey(st.dayView)] || []).forEach(function(ev) {
                    var row = calButton('ph-cal-dlg-row', null, function() { openDetail(ev); });
                    var bar = calEl('span', 'ph-cal-dlg-bar');
                    var c2 = safeColor(ev.color);
                    if (c2) bar.style.background = c2;
                    row.appendChild(bar);
                    var txt = calEl('span', 'ph-cal-dlg-rowtext');
                    txt.appendChild(calEl('span', 'ph-cal-dlg-rowtitle', String(ev.title || 'Meeting')));
                    txt.appendChild(calEl('span', 'ph-cal-dlg-rowmeta', formatWhen(ev) + (ev.projectName ? ' · ' + ev.projectName : '')));
                    row.appendChild(txt);
                    list.appendChild(row);
                });
                dlg.appendChild(list);
            } else { return; }
            var actions = calEl('div', 'ph-cal-dlg-actions');
            if (st.detail) {
                var gu = st.detail.manual ? '' : collectiveUrl(st.detail);
                if (gu) {
                    var g = calEl('a', 'ph-cal-dlg-link ph-cal-dlg-link--primary', 'Open ' + st.detail.projectName);
                    g.href = gu; g.target = '_blank'; g.rel = 'noopener noreferrer'; g.appendChild(calIcon('open'));
                    actions.appendChild(g);
                }
                if (/^https:\/\//i.test(String(st.detail.appUrl || ''))) {
                    var l = calEl('a', 'ph-cal-dlg-link', st.detail.manual ? 'Event link' : 'Basecamp');
                    l.href = st.detail.appUrl; l.target = '_blank'; l.rel = 'noopener noreferrer'; l.appendChild(calIcon('open'));
                    actions.appendChild(l);
                }
            }
            actions.appendChild(calEl('span', 'ph-cal-grow'));
            actions.appendChild(calButton('ph-cal-dlg-close', null, closeModal)).textContent = 'Close';
            dlg.appendChild(actions);
            if (!dlg.hasAttribute('open')) {
                if (dlg.showModal) { try { dlg.showModal(); } catch (e) { dlg.setAttribute('open', ''); } } else dlg.setAttribute('open', '');
            }
        }
        dlg.addEventListener('close', function() { st.dayView = null; st.detail = null; });
        dlg.addEventListener('click', function(e) { if (e.target === dlg) closeModal(); });

        function renderMain() {
            main.textContent = '';
            var bar = calEl('div', 'ph-cal-bar');
            var group = calEl('div', 'ph-cal-group');
            group.setAttribute('role', 'group'); group.setAttribute('aria-label', 'Calendar month');
            group.appendChild(calEl('span', 'ph-cal-group-label', 'Scroll by Month'));
            var prev = calButton('ph-cal-group-btn ph-cal-group-btn--icon', 'Previous month', function() {
                st.cursor = new Date(st.cursor.getFullYear(), st.cursor.getMonth() - 1, 1); renderMain();
            });
            prev.appendChild(calIcon('left')); group.appendChild(prev);
            var lbl = calEl('span', 'ph-cal-group-month', CAL_MONTHS[st.cursor.getMonth()] + ' ' + st.cursor.getFullYear());
            lbl.setAttribute('aria-live', 'polite'); group.appendChild(lbl);
            var next = calButton('ph-cal-group-btn ph-cal-group-btn--icon', 'Next month', function() {
                st.cursor = new Date(st.cursor.getFullYear(), st.cursor.getMonth() + 1, 1); renderMain();
            });
            next.appendChild(calIcon('right')); group.appendChild(next);
            bar.appendChild(group);
            var submit = calEl('a', 'ph-cal-submit');
            submit.href = '/member/submit-event';
            submit.appendChild(calIcon('event'));
            submit.appendChild(document.createTextNode('Submit an Event'));
            bar.appendChild(submit);
            bar.appendChild(calEl('span', 'ph-cal-grow'));
            var refresh = calButton('ph-cal-icon-btn', 'Refresh', load);
            refresh.title = 'Refresh from Basecamp';
            refresh.disabled = st.loading;
            refresh.appendChild(calIcon('refresh'));
            bar.appendChild(refresh);
            main.appendChild(bar);

            if (st.error) { var al = calEl('div', 'ph-cal-alert', st.error); al.setAttribute('role', 'alert'); main.appendChild(al); }
            if (st.loading) {
                var ld = calEl('div', 'ph-cal-loading');
                ld.appendChild(calEl('span', 'ph-cal-spinner'));
                ld.appendChild(calEl('p', null, 'Loading meetings from Basecamp… (first load can take a moment)'));
                main.appendChild(ld);
                return;
            }
            var grid = calEl('div', 'ph-cal-grid');
            var head = calEl('div', 'ph-cal-grid-row ph-cal-grid-head');
            CAL_WEEKDAYS.forEach(function(w) { head.appendChild(calEl('div', 'ph-cal-wd', w)); });
            grid.appendChild(head);
            var todayKey = dayKey(new Date());
            monthWeeks(st.cursor.getFullYear(), st.cursor.getMonth()).forEach(function(week) {
                var row = calEl('div', 'ph-cal-grid-row');
                week.forEach(function(day) {
                    var k = dayKey(day), evs = st.byDay[k] || [];
                    var inMonth = day.getMonth() === st.cursor.getMonth(), isToday = k === todayKey;
                    var cell = calEl('div', 'ph-cal-cell' + (inMonth ? '' : ' is-out') + (isToday && inMonth ? ' is-today' : ''));
                    cell.appendChild(calEl('div', 'ph-cal-daynum', String(day.getDate())));
                    var overflowing = evs.length > CAL_MAX_VISIBLE;
                    var shown = overflowing ? evs.slice(0, CAL_MAX_VISIBLE - 1) : evs;
                    var stack = calEl('div', 'ph-cal-stack');
                    shown.forEach(function(ev) { stack.appendChild(eventChip(ev, openDetail)); });
                    if (overflowing) {
                        stack.appendChild(calButton('ph-cal-more', null, function() { openDay(day); }))
                            .textContent = '+' + (evs.length - shown.length) + ' more';
                    }
                    cell.appendChild(stack);
                    row.appendChild(cell);
                });
                grid.appendChild(row);
            });
            main.appendChild(grid);
            if (!st.error && !st.events.length) main.appendChild(calEl('p', 'ph-cal-empty', 'No meetings scheduled in this window.'));
        }

        function load() {
            st.loading = true; st.error = '';
            renderMain();
            var from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - CAL_PAST_DAYS);
            var to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + CAL_FUTURE_DAYS, 23, 59, 59);
            var qs = '?from=' + encodeURIComponent(from.toISOString()) + '&to=' + encodeURIComponent(to.toISOString());
            return fetchPortal('/api/member/calendar' + qs)
                .then(function(r) {
                    if (r.status === 401 || r.status === 403) {
                        main.hidden = true;
                        section.classList.add('ph-calendar--solo');
                        renderCalendarSignIn(body);
                        return null;
                    }
                    if (!r.ok) throw new Error('status ' + r.status);
                    return r.json();
                })
                .then(function(data) {
                    if (!data) return;
                    st.events = Array.isArray(data.events) ? data.events.filter(function(e) { return e && e.startsAt && !isNaN(Date.parse(e.startsAt)); }) : [];
                    st.loading = false;
                    index();
                    renderMain();
                    renderCalendar(body, selectUpcoming(st.events, Date.now()), openDetail);
                })
                .catch(function() {
                    st.loading = false; st.error = 'Could not load the meeting calendar.';
                    renderMain();
                    renderCalendar(body, [], openDetail);
                });
        }
        load();
    }

    /** First-visit notifications prompt: "Not now" hides it for good. */
    function initNotifyIntro() {
        var btn = document.querySelector('[data-ph-intro-dismiss]');
        if (!btn) return;
        btn.addEventListener('click', function() {
            var box = document.getElementById('ph-notify-intro');
            if (box) box.hidden = true;
            try {
                fetch(NC_BASE + '/index.php/apps/projecthub/intro/notifications', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'requesttoken': getToken(), 'Accept': 'application/json' }
                });
            } catch (e) { /* ignore */ }
        });
    }

    function init() {
        initNotifyIntro();
        initMemberCalendar();
        var path = location.pathname || '';
        if (path.indexOf('/apps/collectives') !== -1) {
            initCollectives();
        } else if (path.indexOf('/apps/projecthub') !== -1) {
            initProjectHub();
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
