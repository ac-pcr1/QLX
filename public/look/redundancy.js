// TOOLS · Redundancy test (KD-21). Interactive simulation only — no peer API, no live DMX, no station branding.
(() => {
  const Q = window.QLX, { h } = Q;
  const stages = [
    { title: 'Configure B without touching A', copy: 'Stage a copy of A’s show on B. Match version, show revision, patch, universes and destinations before rehearsal.', steps: ['Check B configuration'] },
    { title: 'Simulate A loss in B’s sandbox', copy: 'Keep A in service. Isolate B from production sACN, tally and commands; inject a mock loss into B and compare resolved frames offline.', steps: ['Inject simulated A loss', 'Verify and clear dry run'] },
    { title: 'Transfer production A → B', copy: 'First close A’s command ingress, then fence and verify A’s transmission off, then allow B output. Both command gates stay closed.', steps: ['Close inputs on A', 'Fence output on A', 'Verify A absent on wire', 'Allow B output only'] },
    { title: 'Verify B before enabling commands', copy: 'Match B’s CID, universes and levels at the receivers; prove A is still absent. Then restore commands to B only and check Trigger Log.', steps: ['Verify B as sole sender', 'Enable inputs on B only', 'Verify command routing on B'] },
    { title: 'Return production B → A', copy: 'Reconcile current show/runtime from B to fenced A. Use the same break-before-make steps; don’t automatically fail back.', steps: ['Check A ready to return', 'Close inputs on B', 'Fence output on B', 'Verify B absent on wire', 'Allow A output only', 'Verify A as sole sender', 'Enable inputs on A only', 'Verify normal state'] },
  ];
  const sample = [
    { output: 'A', inputs: 'A', role: 'A', ack: 'B: sender off', wire: 'A only' },
    { output: 'A', inputs: 'A', role: 'A', ack: 'B: sender off', wire: 'A only' },
    { output: 'A', inputs: 'A', role: 'A', ack: 'B: sender off', wire: 'A only' },
    { output: 'B', inputs: null, role: 'B', ack: 'B: sender on', wire: 'Awaiting independent check' },
    { output: 'B', inputs: 'B', role: 'B', ack: 'A: sender off', wire: 'B only' },
  ];
  const routes = ['RossTalk · TCP', 'Closures · UDP', 'OSC · UDP', 'HTTP command / CLI', 'Deck / Companion · HTTP', 'Kiosk fire · HTTP', 'Other / site routes', 'sACN monitor · read-only'];
  const sameScope = 'Receiver-side R1 · U01–04 · CID suffix A:0f3a / B:982c';
  const initialMessage = 'A works normally. B remains fenced. Select a stage to preview it or follow the guided sequence.';

  let rootEl = null, state = null, endpoint = 'lx-b.example.invalid';

  const tone = (text, kind) => h('span', { class: kind || '' }, text);
  const goesDark = () => state.stage === 2 || state.stage === 4;
  const currentStep = () => stages[state.stage].steps[state.index];
  const needsConsent = () => (state.stage === 2 || state.stage === 4) && state.index === 0;

  function choose(stage) {
    state = { ...sample[stage], stage, index: 0, dry: false, scenario: 'normal', complete: false, consent: false,
      message: stage ? 'Scenario loaded. All steps and readings are simulated.' : initialMessage };
    draw();
  }

  function blockReason() {
    if (state.complete) return '';
    if (state.scenario === 'dual') return 'Hold: unexpected second sender. Keep the candidate fenced; contain the extra source and verify again.';
    if (state.scenario === 'stale') return 'Hold: B’s role, sender and command gate are Unknown. Do not treat a timeout as fencing.';
    if (state.scenario === 'blind') return 'Hold: fresh receiver-side scope is missing. Acknowledgement cannot replace wire evidence.';
    if (state.scenario === 'ingress') return 'Hold: B has an unverified HTTP route. Inventory and recheck all ingress before release.';
    if (needsConsent() && !state.consent) return 'Confirm the approved window before advancing. With one path, the break may be visible on air.';
    return '';
  }

  function node(server) {
    const stale = state.scenario === 'stale' && server === 'B';
    const transmitting = state.output === server;
    const off = state.output !== server;
    const isDryB = state.dry && server === 'B';
    const role = isDryB ? 'Simulated leader' : state.role === server ? 'Active' : 'Standby';
    const ingressUnknown = state.scenario === 'ingress' && server === 'B';
    const value = (text, kind) => stale ? tone('Unknown', 'amber') : tone(text, kind);
    const gate = ingressUnknown ? tone('Unknown coverage', 'amber') : value(state.inputs === server ? 'Enabled' : 'Blocked', state.inputs === server ? 'green' : 'blue');
    const frame = value(transmitting ? 'Transmitting' : 'Transmission off', transmitting ? 'green' : 'blue');
    const status = stale ? 'NO REPLY · 18 s' : server === 'A' ? 'FRESH · 1 s' : 'FRESH · 2 s';
    const wireState = state.scenario === 'dual' || state.scenario === 'blind' ? 'Inspect independent witness'
      : transmitting ? 'Production path assigned' : 'Production fence: closed';
    return h('article', { class: 'rd-node' },
      h('header', { class: 'rd-node-head' },
        h('div', {}, h('span', { class: 'rd-letter' }, server), h('div', {}, h('b', {}, `Server ${server}`), h('span', { class: 'dim m' }, server === 'A' ? 'Primary' : 'Secondary'))),
        h('span', { class: 'tag' + (stale ? ' warn' : '') }, status)),
      h('dl', { class: 'rd-fields' },
        h('div', {}, h('dt', {}, 'Runtime role'), h('dd', {}, value(role, role === 'Active' ? 'green' : 'blue')), h('span', { class: 'detail' }, stale ? 'Last report is historical' : isDryB ? 'Sandbox only · A still active' : 'Does not control sender gate')),
        h('div', {}, h('dt', {}, 'DMX output · sACN sender'), h('dd', {}, frame), h('span', { class: 'detail' }, stale ? (off ? 'Independent fence: closed' : 'Independent fence: open') : off ? 'Production fence: closed' : 'Local report · see wire evidence')),
        h('div', {}, h('dt', {}, 'External command inputs'), h('dd', {}, gate), h('span', { class: 'detail' }, stale || ingressUnknown ? 'No blanket isolation claim' : state.inputs === server ? 'Mapped routes permitted here' : 'Mapped routes reject commands'))),
      h('footer', { class: 'rd-foot' }, h('span', { class: 'dim m' }, 'Show sample · patch mock · U01–04'), h('span', { class: 'detail' }, stale ? 'Historical only · do not use to release' : wireState)));
  }

  function advance() {
    if (blockReason() || state.complete) return;
    if (state.stage === 0) {
      if (!endpoint.trim()) { state.message = 'Enter B’s management address to continue the simulation.'; draw(); return; }
      choose(1); state.message = 'B identity, show and patch match in this sample. Its production fence and input block remain closed.'; draw(); return;
    }
    if (state.stage === 1) {
      if (state.index === 0) { state.dry = true; state.message = 'B elected inside the sandbox only. Compare mock frames; A continues serving the production path.'; }
      else { choose(2); state.message = 'Dry run passed. B is back in standby; sandbox traffic never reached production.'; draw(); return; }
    }
    if (goesDark()) {
      const outgoing = state.stage === 2 ? 'A' : 'B';
      const incoming = outgoing === 'A' ? 'B' : 'A';
      const action = currentStep();
      if (action.startsWith('Check')) state.message = 'A’s current show/runtime and routes checked. Both output and ingress states unchanged.';
      if (action.startsWith('Close')) { state.inputs = null; state.message = `${outgoing} command inputs blocked. ${outgoing} still sends; no queued commands will replay.`; }
      if (action.startsWith('Fence')) { state.output = null; state.ack = `${outgoing}: sender off`; state.wire = 'Awaiting independent check'; state.message = 'Off acknowledged and old fence closed; keep the incoming fence closed while verifying the wire.'; }
      if (action.includes('absent')) { state.wire = 'Neither A nor B observed'; state.message = 'Fresh simulated witness: former CID absent and all mapped paths checked. The incoming sender may now be allowed.'; }
      if (action.startsWith('Allow')) {
        if (incoming === 'B') { choose(3); state.message = 'B acknowledges sender on. A remains fenced. B command inputs stay blocked until wire verification.'; draw(); return; }
        state.role = incoming; state.output = incoming; state.ack = `${incoming}: sender on`; state.wire = 'Awaiting independent check';
        state.message = `${incoming} acknowledges sender on. Command inputs still blocked on both servers.`;
      }
    }
    if (state.stage >= 3) {
      const target = state.stage === 3 ? 'B' : 'A';
      const other = target === 'A' ? 'B' : 'A';
      if (currentStep().includes('sole sender')) { state.wire = `${target} only`; state.message = `${target} is the sole observed CID on mapped paths; receiver levels match. ${other} stays fenced.`; }
      if (currentStep().startsWith('Enable')) { state.inputs = target; state.message = `Target ${target} only. Mapped routes reopened; ${other} remains blocked. Check both Trigger Logs.`; }
      if (currentStep().startsWith('Verify command')) { choose(4); state.message = 'Trigger Log sample: command accepted once on B and refused on A. A stays fenced.'; draw(); return; }
      if (currentStep() === 'Verify normal state') { state.complete = true; state.message = 'A: sole observed sender, command accepted once. B: fenced, command refused. No automatic failback.'; draw(); return; }
    }
    state.index += 1;
    draw();
  }

  function draw() {
    if (!rootEl || !state) return;
    const card = stages[state.stage];
    const problem = blockReason();
    const pathMode = state.scenario === 'dual' ? 'Unexpected second sender · stop transfer'
      : state.scenario === 'blind' ? 'Receiver-side evidence unknown · stop transfer'
      : state.output === null ? 'Output gap · both production fences closed'
      : 'Single production path · controlled window required';
    const ack = state.scenario === 'stale' ? 'B: Unknown · no current report' : state.ack;
    const wire = state.scenario === 'blind' ? 'Unknown · observer unavailable'
      : state.scenario === 'dual' ? 'Two CIDs · A + B seen' : state.wire;
    const wireClass = state.scenario === 'dual' ? 'red' : state.scenario === 'blind' || String(state.wire).startsWith('Awaiting') ? 'amber' : 'green';

    rootEl.replaceChildren(h('div', { class: 'pad rdpage' },
      h('div', { class: 'hd' }, 'SERVER REDUNDANCY TEST'),
      h('p', { class: 'dim m' }, 'Simulation only. Hostnames and readings are mock data — nothing connects to a peer or sends DMX.'),
      h('div', { class: 'rd-path' }, h('span', {}, pathMode), h('span', { class: 'dim' }, 'Break before make · interruption possible')),
      h('ol', { class: 'rd-steps' }, ...stages.map((s, i) => h('li', {},
        h('button', { type: 'button', 'aria-current': i === state.stage ? 'step' : null, onclick: () => { choose(i); Q.feedback(`REDUNDANCY STAGE · ${i + 1}`); } },
          h('span', { class: 'num' }, String(i + 1).padStart(2, '0')), h('span', {}, s.title.split(' ').slice(0, 3).join(' ')))))),
      h('div', { class: 'rd-grid' },
        h('div', { class: 'rd-servers' }, node('A'), node('B')),
        h('section', { class: 'rd-work' },
          h('div', { class: 'hd' }, 'TEST SEQUENCE'),
          h('h3', {}, state.complete ? 'Normal configuration restored' : card.title),
          h('p', { class: 'dim' }, state.complete ? 'A is the sole observed sender and accepts mapped command inputs. B is fenced and rejects commands; monitoring stays available.' : card.copy),
          state.stage === 0 ? h('label', { class: 'rd-field' }, h('span', { class: 'k' }, 'B MANAGEMENT ADDRESS'),
            h('input', { class: 'm', value: endpoint, spellcheck: 'false', oninput: e => { endpoint = e.target.value; } })) : null,
          needsConsent() ? h('label', { class: 'rd-consent' },
            h('input', { type: 'checkbox', checked: state.consent, onchange: e => { state.consent = e.target.checked; draw(); } }),
            h('span', {}, 'Confirm approved transfer window (output gap possible).')) : null,
          !(state.stage === 0 || needsConsent()) ? h('div', { class: 'dim m' }, 'Changes apply only to this preview.') : null,
          h('label', { class: 'rd-field' }, h('span', { class: 'k' }, 'SIMULATE AN EXCEPTION'),
            h('select', { onchange: e => {
              const previous = state.scenario;
              state.scenario = e.target.value;
              if (state.scenario === 'normal' && previous !== 'normal') state.message = 'Exception cleared in this mock. Recheck fresh gate and receiver evidence before continuing.';
              const pending = currentStep();
              const requiresFreshWire = (goesDark() && pending.startsWith('Allow')) || pending.startsWith('Enable');
              if (!state.complete && previous !== 'normal' && state.scenario === 'normal' && requiresFreshWire) {
                state.index -= 1; state.wire = 'Awaiting independent check';
              }
              draw();
            } },
              [['normal', 'None'], ['stale', 'B stale / unreachable'], ['blind', 'Observer coverage lost'], ['dual', 'Unexpected second sender'], ['ingress', 'Unverified command route']]
                .map(([v, l]) => h('option', { value: v, selected: state.scenario === v }, l)))),
          h('div', { class: 'rd-actions' },
            h('button', { class: 'on', disabled: !!problem || state.complete, onclick: () => { advance(); Q.feedback('REDUNDANCY · ADVANCE'); } },
              state.complete ? 'Sequence complete' : currentStep()),
            h('button', { onclick: () => { endpoint = 'lx-b.example.invalid'; choose(0); Q.feedback('REDUNDANCY · RESET'); } }, 'RESET')),
          h('p', { class: 'rd-msg m', role: 'status' }, problem || state.message))),
      h('div', { class: 'rd-signals' },
        h('section', { class: 'panel' },
          h('div', { class: 'hd' }, 'sACN SENDER EVIDENCE'),
          h('dl', { class: 'rd-receipt' },
            h('div', {}, h('dt', {}, '01 / Server acknowledgement'), h('dd', {}, ack), h('span', { class: 'detail' }, 'Request receipt + sender gate state. Not delivery proof.')),
            h('div', {}, h('dt', {}, '02 / Independent wire observer'), h('dd', { class: wireClass }, wire), h('span', { class: 'detail' }, state.scenario === 'blind' ? 'No fresh coverage · last sample is history' : sameScope))),
          h('p', { class: 'dim m' }, 'Evidence to promote: verify old CID absent after termination and no second active CID on every mapped universe.')),
        h('section', { class: 'panel' },
          h('div', { class: 'hd' }, 'COMMAND INGRESS COVERAGE'),
          h('table', { class: 't' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Route'), h('th', {}, 'Server A'), h('th', {}, 'Server B'))),
            h('tbody', {}, ...routes.map((route, index) => {
              const cell = server => {
                if (index === 7) return tone('Observe only*', 'blue');
                if ((server === 'B' && state.scenario === 'stale') || (index === 3 && server === 'B' && state.scenario === 'ingress')) return tone('Unknown', 'amber');
                if (index === 6) return tone('Not configured†', 'blue');
                return state.inputs === server ? tone('Allowed', 'green') : tone('Blocked', 'blue');
              };
              return h('tr', {}, h('th', { scope: 'row' }, route), h('td', {}, cell('A')), h('td', {}, cell('B')));
            }))),
          h('p', { class: 'dim m' }, 'Proposed: deny before execution; discard rather than queue/replay. Unknown is not Off.')))));
  }

  Q.addPage('redundancy', {
    mount(root) { rootEl = root; choose(0); },
    leave() { rootEl = null; },
    render() { /* simulation state is local; redraw only on interaction */ },
  });
})();
