/**
 * Device Details: "Visitors" tab on the YOURLS stats page.
 *
 * Reads the click records printed by plugin.php (<script type="application/json" class="dd-data">)
 * and renders them as a Timeline, a compact Table or a Summary. Everything is built with DOM nodes
 * and textContent, never innerHTML, because user agents and referrers are visitor-controlled.
 */
(function () {
	'use strict';

	var PAGE_SIZE = 50;
	var SUMMARY_TOP = 8;
	var STORAGE_VIEW = 'deviceDetails:view';
	var STORAGE_BOTS = 'deviceDetails:hideBots';
	var VIEWS = [
		{ id: 'timeline', label: 'Timeline' },
		{ id: 'table', label: 'Table' },
		{ id: 'summary', label: 'Summary' }
	];
	var DEVICE_TYPES = ['desktop', 'mobile', 'tablet', 'bot'];
	var BOT_NAME = /([A-Za-z][\w-]*(?:bot|crawler|spider|fetcher|preview)[\w-]*)(?:\/([\d.]+))?/i;
	var TRAILING_VERSION = /\s+[\d][\w.]*$/;
	var HTTP_URL = /^https?:\/\//i;

	// ---- small helpers -----------------------------------------------------------------------

	function el(tag, attrs, children) {
		var node = document.createElement(tag);
		Object.keys(attrs || {}).forEach(function (key) {
			var value = attrs[key];
			if (value === null || value === undefined || value === false) {
				return;
			}
			if (key === 'text') {
				node.textContent = value;
			} else if (key === 'className') {
				node.className = value;
			} else if (key.indexOf('on') === 0 && typeof value === 'function') {
				node.addEventListener(key.slice(2), value);
			} else {
				node.setAttribute(key, value === true ? '' : value);
			}
		});
		(children || []).forEach(function (child) {
			if (child === null || child === undefined || child === '') {
				return;
			}
			node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
		});
		return node;
	}

	function store(key, value) {
		try {
			if (value === undefined) {
				return window.localStorage.getItem(key);
			}
			window.localStorage.setItem(key, value);
		} catch (e) {
			// Storage can be unavailable (private mode, blocked): just don't remember.
		}
		return null;
	}

	function host(url) {
		var match = /^[a-z][\w+.-]*:\/\/([^\/?#:]+)/i.exec(url || '');
		return match ? match[1].replace(/^www\./i, '') : (url || '');
	}

	function plural(n, one, many) {
		return n + ' ' + (n === 1 ? one : many);
	}

	// ---- derived fields ------------------------------------------------------------------------

	function botName(v) {
		var match = BOT_NAME.exec(v.ua || '');
		return match ? match[1] + (match[2] ? ' ' + match[2] : '') : 'Bot';
	}

	function deviceLabel(v) {
		if (v.bot) {
			return botName(v);
		}
		var name = [v.vendor, v.model].filter(Boolean).join(' ').trim();
		if (v.vendor && v.model && v.model.indexOf(v.vendor) === 0) {
			name = v.model;
		}
		return name || (v.type ? capitalize(v.type) : 'Unknown device');
	}

	function software(v) {
		var parts = [v.browser, v.os].filter(Boolean);
		if (v.bot) {
			// Bots are already named from their user agent; don't repeat it as the "browser".
			var name = botName(v).toLowerCase();
			parts = parts.filter(function (p) { return p.toLowerCase() !== name; });
		}
		return parts.join(' · ');
	}

	function capitalize(s) {
		return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
	}

	function place(v) {
		return [v.city, v.country].filter(Boolean).join(', ') || 'Unknown location';
	}

	function typeKey(v) {
		return DEVICE_TYPES.indexOf(v.type) === -1 ? 'other' : v.type;
	}

	function searchText(v) {
		return [v.utc, v.local, v.city, v.region, v.country, v.ip, v.ua, v.browser, v.os, v.model, v.vendor, v.type, v.referrer || 'direct']
			.join(' ').toLowerCase();
	}

	// ---- shared pieces -------------------------------------------------------------------------

	function typePill(v) {
		return el('span', { className: 'dd-pill dd-type-' + typeKey(v), text: v.bot ? 'bot' : (v.type || 'other') });
	}

	function referrerNode(v) {
		if (!v.referrer) {
			return el('span', { className: 'dd-ref dd-ref-direct', text: 'Direct' });
		}
		var label = host(v.referrer);
		return HTTP_URL.test(v.referrer)
			? el('a', { className: 'dd-ref', href: v.referrer, title: v.referrer, target: '_blank', rel: 'noopener noreferrer nofollow', text: label })
			: el('span', { className: 'dd-ref', title: v.referrer, text: label });
	}

	function ipNode(v) {
		return el('span', { className: 'dd-ip' }, [
			el('a', { href: v.whois, target: '_blank', rel: 'noopener noreferrer', title: 'Whois ' + v.ip, text: v.ip }),
			v.me ? el('span', { className: 'dd-you', text: 'you' }) : null
		]);
	}

	function detailsList(v) {
		var rows = [
			['Time (UTC)', v.utc],
			['Visitor local time', v.local ? v.local + (v.tz ? ' (' + v.tz + ')' : '') : ''],
			['Location', [v.city, v.region, v.country].filter(Boolean).join(', ')],
			['IP address', v.ip],
			['Device', [v.vendor, v.model].filter(Boolean).join(' ') + (v.type ? ' (' + v.type + ')' : '')],
			['Browser', v.browser],
			['Operating system', v.os],
			['Engine', v.engine],
			['Referrer', v.referrer || 'Direct'],
			['User agent', v.ua]
		];
		var dl = el('dl', { className: 'dd-details' });
		rows.forEach(function (row) {
			if (!row[1] || !String(row[1]).trim()) {
				return;
			}
			dl.appendChild(el('dt', { text: row[0] }));
			dl.appendChild(el('dd', { className: row[0] === 'User agent' ? 'dd-ua' : null, text: row[1] }));
		});
		return dl;
	}

	function moreButton(state, total, rerender) {
		if (state.shown >= total) {
			return null;
		}
		var next = Math.min(PAGE_SIZE, total - state.shown);
		return el('p', { className: 'dd-more' }, [
			el('button', {
				type: 'button',
				className: 'button',
				text: 'Show ' + next + ' more (' + (total - state.shown) + ' left)',
				onclick: function () {
					state.shown += PAGE_SIZE;
					rerender();
				}
			})
		]);
	}

	// ---- views ---------------------------------------------------------------------------------

	function renderTimeline(visits, state, rerender) {
		var wrap = el('div', { className: 'dd-timeline' });
		var day = null;
		var list = null;
		var counts = {};
		visits.forEach(function (v) {
			var d = (v.utc || '').slice(0, 10);
			counts[d] = (counts[d] || 0) + 1;
		});

		visits.slice(0, state.shown).forEach(function (v) {
			var d = (v.utc || '').slice(0, 10);
			if (d !== day) {
				day = d;
				wrap.appendChild(el('h3', { className: 'dd-day' }, [
					d || 'Unknown date',
					el('span', { className: 'dd-day-count', text: plural(counts[d], 'click', 'clicks') })
				]));
				list = el('ol', { className: 'dd-list' });
				wrap.appendChild(list);
			}

			list.appendChild(el('li', { className: 'dd-item' + (v.me ? ' dd-me' : '') + (v.bot ? ' dd-bot' : '') }, [
				el('div', { className: 'dd-when', title: v.utc + ' UTC' }, [
					el('span', { className: 'dd-time', text: (v.utc || '').slice(11, 16) }),
					el('span', { className: 'dd-sub', text: 'UTC' })
				]),
				el('div', { className: 'dd-main' }, [
					el('div', { className: 'dd-line' }, [
						typePill(v),
						el('strong', { text: deviceLabel(v) }),
						software(v) ? el('span', { className: 'dd-muted', text: software(v) }) : null
					]),
					el('div', { className: 'dd-line dd-sub' }, [
						el('span', { text: place(v) }),
						v.local ? el('span', { title: 'Visitor local time', text: v.local.slice(11, 16) + ' local' + (v.tz ? ' (' + v.tz + ')' : '') }) : null,
						ipNode(v)
					]),
					el('details', {}, [el('summary', { text: 'Details' }), detailsList(v)])
				]),
				el('div', { className: 'dd-side' }, [referrerNode(v)])
			]));
		});

		wrap.appendChild(moreButton(state, visits.length, rerender) || document.createTextNode(''));
		return wrap;
	}

	function renderTable(visits, state, rerender) {
		var body = el('tbody');
		visits.slice(0, state.shown).forEach(function (v) {
			var detailRow = el('tr', { className: 'dd-detail-row', hidden: true }, [
				el('td', { colspan: '6' }, [detailsList(v)])
			]);
			var toggle = el('button', {
				type: 'button',
				className: 'dd-toggle',
				'aria-expanded': 'false',
				title: 'Show details',
				text: '▸',
				onclick: function () {
					var open = detailRow.hidden;
					detailRow.hidden = !open;
					toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
					toggle.textContent = open ? '▾' : '▸';
				}
			});
			body.appendChild(el('tr', { className: (v.me ? 'dd-me' : '') + (v.bot ? ' dd-bot' : '') }, [
				el('td', { className: 'dd-nowrap', title: v.local ? 'Visitor local: ' + v.local + (v.tz ? ' ' + v.tz : '') : null }, [toggle, ' ', v.utc.slice(0, 16)]),
				el('td', { text: place(v) }),
				el('td', {}, [typePill(v), ' ', deviceLabel(v)]),
				el('td', { text: software(v) || '—' }),
				el('td', {}, [referrerNode(v)]),
				el('td', {}, [ipNode(v)])
			]));
			body.appendChild(detailRow);
		});

		var table = el('table', { className: 'dd-table' }, [
			el('thead', {}, [el('tr', {}, ['When (UTC)', 'Location', 'Device', 'Browser · OS', 'Referrer', 'IP'].map(function (h) {
				return el('th', { scope: 'col', text: h });
			}))]),
			body
		]);

		return el('div', {}, [el('div', { className: 'dd-scroll' }, [table]), moreButton(state, visits.length, rerender)]);
	}

	function tally(visits, keyFn) {
		var counts = {};
		visits.forEach(function (v) {
			var key = keyFn(v) || 'Unknown';
			counts[key] = (counts[key] || 0) + 1;
		});
		return Object.keys(counts)
			.map(function (key) { return { label: key, count: counts[key] }; })
			.sort(function (a, b) { return b.count - a.count || a.label.localeCompare(b.label); });
	}

	function barList(title, rows, total) {
		var shown = rows.slice(0, SUMMARY_TOP);
		var rest = rows.slice(SUMMARY_TOP).reduce(function (sum, r) { return sum + r.count; }, 0);
		if (rest) {
			shown.push({ label: 'Other', count: rest });
		}
		return el('section', { className: 'dd-card' }, [
			el('h3', { text: title }),
			el('ul', { className: 'dd-bars' }, shown.map(function (r) {
				var pct = total ? Math.round((r.count / total) * 100) : 0;
				return el('li', { title: r.count + ' (' + pct + '%)' }, [
					el('span', { className: 'dd-bar-label', text: r.label }),
					el('span', { className: 'dd-bar-track' }, [el('span', { className: 'dd-bar-fill', style: 'width:' + Math.max(pct, 2) + '%' })]),
					el('span', { className: 'dd-bar-value', text: String(r.count) })
				]);
			}))
		]);
	}

	function renderSummary(visits, all) {
		var bots = all.filter(function (v) { return v.bot; }).length;
		var total = visits.length;
		var withoutVersion = function (s) { return (s || '').replace(TRAILING_VERSION, ''); };

		return el('div', {}, [
			el('p', { className: 'dd-totals' }, [
				el('strong', { text: plural(all.length - bots, 'human visit', 'human visits') }),
				' · ' + plural(bots, 'bot visit', 'bot visits'),
				' · ' + plural(tally(all, function (v) { return v.ip; }).length, 'unique IP', 'unique IPs')
			]),
			el('div', { className: 'dd-grid' }, [
				barList('Device type', tally(visits, function (v) { return capitalize(v.bot ? 'bot' : (v.type || 'other')); }), total),
				barList('Browser', tally(visits, function (v) { return v.bot ? botName(v) : withoutVersion(v.browser); }), total),
				barList('Operating system', tally(visits, function (v) { return withoutVersion(v.os); }), total),
				barList('Location', tally(visits, place), total),
				barList('Referrer', tally(visits, function (v) { return v.referrer ? host(v.referrer) : 'Direct'; }), total),
				barList('Device', tally(visits, deviceLabel), total)
			])
		]);
	}

	// ---- app -----------------------------------------------------------------------------------

	function init(root) {
		var dataNode = root.parentNode.querySelector('script.dd-data');
		var data;
		try {
			data = JSON.parse(dataNode ? dataNode.textContent : '{}');
		} catch (e) {
			data = {};
		}
		var all = Array.isArray(data.visits) ? data.visits : [];
		var savedView = store(STORAGE_VIEW);
		var savedBots = store(STORAGE_BOTS);

		var state = {
			view: VIEWS.some(function (v) { return v.id === savedView; }) ? savedView : VIEWS[0].id,
			hideBots: savedBots === null ? true : savedBots === '1',
			query: '',
			shown: PAGE_SIZE
		};

		var output = el('div', { className: 'dd-output', 'aria-live': 'polite' });
		var status = el('span', { className: 'dd-status' });
		var viewButtons = VIEWS.map(function (view) {
			return el('button', {
				type: 'button',
				className: 'dd-view',
				'data-view': view.id,
				text: view.label,
				onclick: function () {
					state.view = view.id;
					state.shown = PAGE_SIZE;
					store(STORAGE_VIEW, view.id);
					render();
				}
			});
		});
		var botsBox = el('input', {
			type: 'checkbox',
			checked: state.hideBots,
			onchange: function () {
				state.hideBots = botsBox.checked;
				state.shown = PAGE_SIZE;
				store(STORAGE_BOTS, state.hideBots ? '1' : '0');
				render();
			}
		});
		var search = el('input', {
			type: 'search',
			className: 'text dd-search',
			placeholder: 'Filter: city, browser, IP, referrer…',
			'aria-label': 'Filter visits',
			oninput: function () {
				state.query = search.value.trim().toLowerCase();
				state.shown = PAGE_SIZE;
				render();
			}
		});

		root.appendChild(el('div', { className: 'dd-toolbar' }, [
			el('div', { className: 'dd-views', role: 'group', 'aria-label': 'View' }, viewButtons),
			el('label', { className: 'dd-check' }, [botsBox, ' Hide bots']),
			search,
			status
		]));
		root.appendChild(output);

		function render() {
			var visits = all.filter(function (v) {
				return !(state.hideBots && v.bot) && (!state.query || searchText(v).indexOf(state.query) !== -1);
			});

			viewButtons.forEach(function (b) {
				var on = b.getAttribute('data-view') === state.view;
				b.className = 'dd-view' + (on ? ' dd-active' : '');
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});

			var hidden = all.length - visits.length;
			status.textContent = plural(visits.length, 'visit', 'visits')
				+ (hidden ? ' (' + hidden + ' hidden)' : '')
				+ (all.length >= data.limit ? ' · latest ' + data.limit : '');

			output.textContent = '';
			if (!visits.length) {
				output.appendChild(el('p', { className: 'dd-empty', text: all.length ? 'No visits match.' : 'No visits yet.' }));
				return;
			}
			if (state.view === 'table') {
				output.appendChild(renderTable(visits, state, render));
			} else if (state.view === 'summary') {
				output.appendChild(renderSummary(visits, all));
			} else {
				output.appendChild(renderTimeline(visits, state, render));
			}
		}

		render();
	}

	function start() {
		Array.prototype.forEach.call(document.querySelectorAll('[data-dd]'), init);
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', start);
	} else {
		start();
	}
})();
