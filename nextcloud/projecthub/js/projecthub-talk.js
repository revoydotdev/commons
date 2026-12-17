/**
 * Project Hub — Talk (spreed) only.
 *  - Collapses the left conversation list on page load so the chat gets the
 *    full width. Uses the same event Talk itself emits when joining a call,
 *    so NcAppNavigation keeps its own toggle and the user can reopen the list.
 *  - Marks day separators whose only rows were system messages, which
 *    talk.css hides. Without this, a room whose history is all system
 *    messages renders as a column of dates with nothing under them.
 */
(function() {
    'use strict';

    var path = location.pathname || '';
    if (path.indexOf('/apps/spreed') === -1 && path.indexOf('/call/') === -1) return;

    var tries = 0;
    var MAX_TRIES = 40;      // ~10s bound
    var RETRY_DELAY_MS = 250;

    function attempt() {
        var bus = window._nc_event_bus;
        var nav = document.querySelector('.app-navigation');
        if (bus && typeof bus.emit === 'function' && nav) {
            bus.emit('toggle-navigation', { open: false });
            return;
        }
        tries += 1;
        if (tries < MAX_TRIES) setTimeout(attempt, RETRY_DELAY_MS);
    }

    /* ── Day separators left empty once system messages are hidden ── */

    var EMPTY_DAY_ATTR = 'data-ph-empty-day';

    // A rendered message group is li.wrapper; the system ones carry
    // .wrapper--system and are hidden by talk.css. Everything else in the
    // list (date chips, the unread marker) is chrome, not a message.
    function isMessageRow(el) {
        return el.classList.contains('wrapper') && !el.classList.contains('wrapper--system');
    }

    function flagDay(el, hasMessages) {
        if (hasMessages) el.removeAttribute(EMPTY_DAY_ATTR);
        else el.setAttribute(EMPTY_DAY_ATTR, '1');
    }

    function markEmptyDays(list) {
        var pending = null;
        var hasMessages = false;
        for (var i = 0; i < list.children.length; i++) {
            var el = list.children[i];
            if (el.classList.contains('messages-date')) {
                if (pending) flagDay(pending, hasMessages);
                pending = el;
                hasMessages = false;
            } else if (isMessageRow(el)) {
                hasMessages = true;
            }
        }
        if (pending) flagDay(pending, hasMessages);
    }

    var sweepScheduled = false;

    function sweepEmptyDays() {
        if (sweepScheduled) return;
        sweepScheduled = true;
        var run = function() {
            sweepScheduled = false;
            var lists = document.querySelectorAll('ul.scroller__content');
            for (var i = 0; i < lists.length; i++) markEmptyDays(lists[i]);
        };
        // One pass per frame: Talk rerenders the list on every new message.
        if (window.requestAnimationFrame) window.requestAnimationFrame(run);
        else setTimeout(run, 16);
    }

    function watchMessageList() {
        if (window.MutationObserver) {
            new MutationObserver(sweepEmptyDays).observe(document.body, { childList: true, subtree: true });
        }
        sweepEmptyDays();
    }

    function start() {
        attempt();
        watchMessageList();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
