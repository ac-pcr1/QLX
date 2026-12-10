// Read-only diagnostics use the panel's show/state and the existing monitor and health endpoints.
(() => {
  const Q = window.QLX;
  const { h } = Q;
  const TABS = [['overview', 'Overview'], ['sacn', 'sACN'], ['log', 'Trigger Log'], ['profile', 'Profile']];
  const REFRESH_MS = 2000;
  const EMPTY = '—';
  let workspace, renderOverview, stopRefresh, activeTab = 0;

  const head = labels => h('thead', {}, h('tr', {}, labels.map(label => h('th', { scope: 'col' }, label))));
  const cell = (value, className) => h('td', { class: className }, value);
  const tag = (text, kind) => h('span', { class: `tag ${kind}` }, text);
  const text = (value, className) => h('div', { class: className }, value);
  const panel = (label, ...contents) => h('section', { class: 'panel' }, h('h2', { class: 'hd' }, label), ...contents);
  const upper = value => String(value ?? '').toUpperCase();
  const lastSeen = at => at ? `${Math.max(0, Math.round((Date.now() - at) / 1000))} s ago` : 'never';

  // Only poll the open tab. A slow or aborted response cannot repaint a different tab.
  function poll(path, onData, onError) {
    const request = new AbortController();
    let timer;
    async function refresh() {
      try {
        const response = await fetch(path, { signal: request.signal, cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (!request.signal.aborted) onData(data);
      } catch {
        if (!request.signal.aborted) onError();
      } finally {
        if (!request.signal.aborted) timer = setTimeout(refresh, REFRESH_MS);
      }
    }
    refresh();
    return () => { request.abort(); clearTimeout(timer); };
  }

  function overview(host) {
    const rows = h('tbody');
    const spaces = panel('Spaces', h('div', { class: 'diag-scroll' }, h('table', { class: 't', 'aria-label': 'Spaces' },
      head(['Space', 'Look', 'Air', 'Safety', 'GM', 'Overlays', 'FX', 'Programmer / Manual']), rows)));
    const output = h('div'), inputs = h('div'), tally = h('div'), show = h('div');
    const status = h('div', { class: 'diag-note dim', role: 'status' }, 'LOADING HEALTH…');
    host.append(h('div', { class: 'pad diag-overview' }, status, spaces,
      h('div', { class: 'diag-health' }, panel('sACN Output', output), panel('Inputs', inputs), panel('TSL Tally', tally), panel('Show', show))));
    let health, prevShow, prevSpaces;

    function renderHealth() {
      const { sacn, tsl } = health || {};
      output.replaceChildren(...(!sacn ? [text(EMPTY, 'dim')] : sacn.disabled ? [text('OUTPUT OFF', 'dim')] : [
        tag(sacn.errors ? 'OUTPUT ERRORS' : 'SENDING', sacn.errors ? 'air' : 'live'),
        text(`${sacn.rateHz} fps · Universes ${sacn.universes.join(', ') || EMPTY}`),
        text(`${sacn.frames} frames · ${sacn.packets} packets · ${sacn.errors} errors`),
        ...(sacn.lastError ? [text(sacn.lastError, 'diag-error')] : []),
      ]));
      inputs.replaceChildren(...(!health ? [text(EMPTY, 'dim')] : [
        ...[['RossTalk', health.rosstalk], ['Closures', health.closures], ['OSC', health.osc]].map(([label, input]) => h('div', {},
          h('b', {}, label), input ? ` ${input.port} · ` : ' · ',
          input ? tag(input.listening ? 'LISTENING' : 'NOT LISTENING', input.listening ? 'live' : 'air') : h('span', { class: 'dim' }, 'OFF'),
          input ? text(`Last ${lastSeen(input.last)}${input.lastText ? ` · ${input.lastText}` : ''}${input.clients != null ? ` · ${input.clients} clients` : ''}`, 'dim') : null,
          input?.error ? text(input.error, 'diag-error') : null)),
        text(`${health.clients} panel connections`, 'dim'),
      ]));
      const destinations = Object.values(tsl?.destinations || {});
      tally.replaceChildren(...(!tsl ? [text(EMPTY, 'dim')] : tsl.disabled ? [text('TALLY OFF', 'dim')] :
        destinations.length ? destinations.map(dest => h('div', {}, h('b', {}, upper(dest.space)), ' ',
          tag(dest.ok ? 'SENDING' : 'ERROR', dest.ok ? 'live' : 'air'), text(dest.ok ? dest.text : dest.error))) :
          [text('NO TSL TARGET', 'dim')]));
      const warnings = Q.show.warnings || [];
      show.replaceChildren(text(health?.showFile || Q.show.name), ...(warnings.length ? warnings.map(warning => text(warning, 'diag-warn')) :
        [tag('NO WARNINGS', 'live')]));
    }

    renderOverview = () => {
      if (prevShow === Q.show && prevSpaces === Q.state?.spaces) return;
      prevShow = Q.show; prevSpaces = Q.state?.spaces;
      const name = (kind, id) => upper(Q.name(kind, id));
      rows.replaceChildren(...Q.show.spaces.map(space => {
        const state = prevSpaces?.[space.id];
        const safety = state && [state.safe ? tag('SAFE', 'warn') : null, state.blackout ? tag('BLACKOUT', 'air') : null].filter(Boolean);
        const layers = state && [state.programmer ? `PROG ${state.programmer}${state.onStage ? ' ON STAGE' : ''}` : '',
          state.manual ? `MANUAL ${state.manual}` : ''].filter(Boolean).join(' · ');
        return h('tr', {},
          h('th', { scope: 'row' }, space.name),
          cell(state ? name('look', state.look) : EMPTY),
          cell(state ? (state.onAir ? tag('ON AIR', 'air') : h('span', { class: 'dim' }, 'OFF AIR')) : EMPTY),
          cell(safety?.length ? safety : EMPTY),
          cell(state?.gm != null ? `${state.gm}%` : EMPTY, 'diag-num'),
          cell(state?.overlays?.map(item => `${name('overlay', item.overlay)} ${item.level}%`).join(', ') || EMPTY),
          cell(state?.fx?.map(item => `${name('fx', item.fx)} ${item.hz} Hz`).join(', ') || EMPTY),
          cell(layers || EMPTY));
      }));
      renderHealth();
    };
    renderOverview();
    stopRefresh = poll('/api/health', data => {
      if (!data || !Number.isFinite(data.now)) throw new Error('Invalid health response');
      health = data;
      status.textContent = '';
      renderHealth();
    }, () => { status.textContent = health ? 'HEALTH UNAVAILABLE · LAST KNOWN VALUES' : 'HEALTH UNAVAILABLE'; });
  }

  function log(host) {
    const rows = h('tbody'), status = h('div', { class: 'diag-note dim', role: 'status' }, 'LOADING LOG…');
    host.append(h('div', { class: 'pad' }, status, panel('Trigger Log',
      h('div', { class: 'diag-scroll' }, h('table', { class: 't log', 'aria-label': 'Trigger Log' },
        head(['Time', 'Input', 'From', 'Command', 'Result']), rows)))));
    let snapshot;
    stopRefresh = poll('/api/log?n=300', events => {
      if (!Array.isArray(events)) throw new Error('Invalid log response');
      status.textContent = '';
      const next = JSON.stringify(events);
      if (snapshot === next) return;
      snapshot = next;
      rows.replaceChildren(...events.slice().reverse().map(event => h('tr', { class: event.ok ? '' : 'refused' },
        cell(event.at ? new Date(event.at).toLocaleTimeString() : EMPTY), cell(event.input), cell(event.by, 'dim'),
        cell(event.line), cell(event.message))));
    }, () => { status.textContent = snapshot ? 'LOG UNAVAILABLE · LAST KNOWN ENTRIES' : 'LOG UNAVAILABLE'; });
  }

  function clearTab() {
    stopRefresh?.();
    stopRefresh = renderOverview = null;
  }

  // Read-only native mode report from qlx-profile. Select a show profile/mode; no edit or Patch apply.
  function profile(host) {
    const status = h('div', { class: 'diag-note dim', role: 'status' }, 'LOADING NATIVE PROFILE…');
    const profileSel = h('select', { id: 'diag-profile', 'aria-label': 'Profile' });
    const modeSel = h('select', { id: 'diag-mode', 'aria-label': 'Mode' });
    const inspectBtn = h('button', { type: 'button', class: 'on', disabled: true }, 'INSPECT');
    const report = h('pre', { class: 'diag-profile-report', 'aria-live': 'polite' }, '');
    const meta = h('div', { class: 'diag-note dim' });
    host.append(h('div', { class: 'pad diag-profile' },
      status,
      panel('Native mode (qlx-profile)',
        text('Read-only Rust report for a selected fixture mode. Does not edit the show or write sACN.', 'dim m'),
        h('div', { class: 'row diag-profile-pick' },
          h('label', {}, 'PROFILE', profileSel),
          h('label', {}, 'MODE', modeSel),
          inspectBtn),
        meta,
        report)));

    let catalog = [];
    const fillModes = () => {
      const entry = catalog.find(item => item.id === profileSel.value);
      const modes = entry?.modes || [];
      modeSel.replaceChildren(...(modes.length ? modes : ['']).map(mode => h('option', { value: mode }, mode || 'NONE')));
      modeSel.disabled = !modes.length;
      inspectBtn.disabled = !modes.length;
    };
    profileSel.addEventListener('change', fillModes);
    inspectBtn.addEventListener('click', async () => {
      inspectBtn.disabled = true;
      status.textContent = 'RUNNING QLX-PROFILE…';
      report.textContent = '';
      try {
        const q = new URLSearchParams({ profile: profileSel.value, mode: modeSel.value });
        const data = await Q.call('GET', `/api/native/profile/inspect?${q}`);
        if (!data?.ok) {
          status.textContent = data?.message || 'INSPECT FAILED';
          meta.textContent = data?.bin ? `BIN ${data.bin}` : '';
          report.textContent = data?.stderr || '';
          return;
        }
        status.textContent = data.issues ? `REPORT WITH ${data.issues} ISSUE${data.issues === 1 ? '' : 'S'} (EXIT ${data.exitCode})` : `CLEAN REPORT (EXIT ${data.exitCode})`;
        meta.textContent = `${String(data.profile).toUpperCase()} / ${String(data.mode).toUpperCase()} · ${data.bin}`;
        report.textContent = JSON.stringify(data.report, null, 2);
      } catch (error) {
        status.textContent = error?.message || 'INSPECT FAILED';
      } finally {
        inspectBtn.disabled = !modeSel.value;
      }
    });

    Q.call('GET', '/api/native/profile').then(data => {
      if (!data?.ok) {
        status.textContent = data?.message || 'NATIVE PROFILE UNAVAILABLE';
        return;
      }
      catalog = data.profiles || [];
      if (!data.available) {
        status.textContent = 'QLX-PROFILE NOT INSTALLED ON THIS HOST';
        meta.textContent = 'Install ships /usr/local/bin/qlx-profile in the look-engine image, or set QLX_PROFILE_BIN.';
        profileSel.replaceChildren(h('option', { value: '' }, 'NONE'));
        fillModes();
        return;
      }
      status.textContent = catalog.length ? 'SELECT A PROFILE AND MODE' : 'NO PROFILES IN THIS SHOW';
      meta.textContent = `BIN ${data.bin}${data.showFile ? ` · SHOW ${data.showFile}` : ''} · READ ONLY`;
      profileSel.replaceChildren(...(catalog.length ? catalog : [{ id: '', name: 'NONE' }]).map(item =>
        h('option', { value: item.id }, item.id ? `${String(item.name || item.id).toUpperCase()} (${item.id})` : 'NONE')));
      profileSel.disabled = !catalog.length;
      fillModes();
    }).catch(() => { status.textContent = 'NATIVE PROFILE UNAVAILABLE'; });
  }

  let selectTabFn = null;
  Q.addPage('diagnostics', {
    mount(root) {
      const heading = h('h1', { class: 'hd' }, 'Diagnostics');
      const bar = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Diagnostics' });
      const body = h('div', { id: 'diag-panel', class: 'diag-body', role: 'tabpanel', tabindex: '0' });
      workspace = h('section', { class: 'diagnostics' }, h('header', { class: 'diag-header' }, heading, bar), body);
      root.append(workspace);
      let active;
      const buttons = TABS.map(([id, label], index) => h('button', { type: 'button', role: 'tab', id: `diag-tab-${id}`,
        'aria-controls': body.id, onclick: () => select(index, true), onkeydown: event => {
          const target = { ArrowLeft: (index + TABS.length - 1) % TABS.length, ArrowRight: (index + 1) % TABS.length,
            Home: 0, End: TABS.length - 1 }[event.key];
          if (target == null) return;
          event.preventDefault();
          select(target, true);
          buttons[target].focus();
        } }, label));
      function select(index, announce = false) {
        if (index === active) return;
        active = activeTab = index;
        clearTab();
        body.replaceChildren();
        body.scrollTop = 0;
        body.setAttribute('aria-labelledby', buttons[index].id);
        buttons.forEach((button, n) => {
          button.classList.toggle('sel', n === index);
          button.setAttribute('aria-selected', String(n === index));
          button.tabIndex = n === index ? 0 : -1;
        });
        const [id, label] = TABS[index];
        if (announce) Q.feedback(`DIAGNOSTICS VIEW · ${label}`);
        if (id === 'overview') overview(body);
        else if (id === 'log') log(body);
        else if (id === 'profile') profile(body);
        else body.append(h('iframe', { class: 'diag-monitor', src: '/sacn?embed=1', title: 'sACN Monitor' }));
      }
      selectTabFn = select;
      bar.append(...buttons);
      select(activeTab);
    },
    selectTab(index) { selectTabFn?.(index, true); },
    tabLabel() { return TABS[activeTab]?.[1]?.toUpperCase() || 'OVERVIEW'; },
    render() { if (workspace?.isConnected) renderOverview?.(); },
    leave() {
      clearTab();
      selectTabFn = null;
      workspace = null;
      if (Q.page !== 'diagnostics') activeTab = 0;
    },
  });
})();
