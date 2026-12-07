// QLX Eos import: triggers from the map file, and the import report as Markdown.

// map.triggers: { rosstalk: { "<text>": [step...] }, gpi: { "1": [...] }, closures: {...} }. A step is a look id
// (fire), an overlay id (in), "-<group>" (take out the overlays of that exclusive group) or a command object.
export function applyTriggers(doc, report, triggers) {
  const space = Object.keys(doc.spaces)[0];
  const groupOf = g => Object.entries(doc.overlays).filter(([, O]) => O.exclusive === g).map(([id]) => id);
  let n = 0;
  for (const sect of ['gpi', 'rosstalk', 'closures']) for (const [k, steps] of Object.entries(triggers[sect] || {})) {
    const cmds = [];
    const arr = [].concat(steps);
    for (let i = 0; i < arr.length; i++) {
      const s = arr[i];
      if (s && typeof s === 'object') cmds.push(s);
      else if (s === '-fx') cmds.push({ op: 'fx', space, fx: 'all', on: false });
      else if (typeof s === 'string' && s.startsWith('-')) {
        const ids = groupOf(s.slice(1));
        if (!ids.length) report.unmapped.push(`Trigger ${sect} "${k}": no overlays in group ${s.slice(1)}`);
        for (const id of ids) cmds.push({ op: 'overlay', space, overlay: id, on: false });
        // Panel TAKE of the next base look should release the same exclusive group (old talent layer).
        const next = arr[i + 1];
        if (typeof next === 'string' && doc.looks[next]) {
          const g = s.slice(1), L = doc.looks[next];
          const cur = L.releaseExclusive || [];
          if (!cur.includes(g)) L.releaseExclusive = [...cur, g];
        }
      } else if (doc.looks[s]) cmds.push({ op: 'fire', space, look: s });
      else if (doc.overlays[s]) cmds.push({ op: 'overlay', space, overlay: s, on: true });
      else if (doc.fx?.[s]) cmds.push({ op: 'fx', space, fx: s, on: true });
      else report.unmapped.push(`Trigger ${sect} "${k}": no look, overlay or FX "${s}"; step left out`);
    }
    if (!cmds.length) continue;
    doc.triggers[sect][k] = cmds.length === 1 ? cmds[0] : cmds;
    n++;
  }
  report.counts.triggers = n;
}

const list = xs => xs.map(x => `- ${x}`).join('\n');

export function reportMarkdown(doc, report, { file, map }) {
  const c = report.counts;
  const cctOf = I => { const sl = Object.values(doc.profiles[I.pid]?.modes || {})[0]?.slots || []; const x = sl.find(z => z.param === 'cct'); return x ? `${x.min}-${x.max} K` : ''; };
  const prof = Object.entries(report.profiles).map(([t, I]) => `| ${t} | ${Object.values(doc.fixtures).filter(f => f.profile === I.pid).length} | ${I.footprint} | ${cctOf(I)} | ${I.source} |`);
  const S = doc.spaces[Object.keys(doc.spaces)[0]];
  const who = t => doc.groups[t] ? `${doc.groups[t].name} (${doc.groups[t].members.map(f => `${f} ${doc.fixtures[f]?.label || ''}`.trim()).join(', ')})` : `${t} ${doc.fixtures[t]?.label || ''}`.trim();
  const blk = b => Object.entries(b || {}).map(([t, v]) => `- ${who(t)}: ${Object.entries(v).map(([p, x]) => `${p} ${typeof x === 'object' ? JSON.stringify(x) : x}`).join(', ')}`);
  const hits = Object.entries(doc.fx || {}).map(([id, X]) => `- ${id} "${X.name}": ${X.type}, ${X.steps?.length ?? 0} steps over ${X.period} s on ${X.targets.length} fixtures; ${X.source || ''}`);
  const home = Object.entries(c.homePalette.types).map(([t, s]) => `- ${t}: ${s}`);
  const lines = [
    `# Eos import report`,
    ``,
    `Source: ${file}${doc.source?.ascii ? ` and ${doc.source.ascii}` : ''}${map ? `, map ${map}` : ''}. Show: ${doc.name}, space ${Object.keys(doc.spaces)[0]}.`,
    ``,
    `## Counts`,
    ``,
    `- Channels in the export patch: ${c.channels}; patched fixtures in the show: ${c.fixtures} (${c.unpatched} without an address left out)`,
    `- DMX slots used: ${c.addresses}; second addresses: ${c.secondAddresses}`,
    `- Fixture types: ${c.fixtureTypes} (${Object.entries(c.profilesBySource).map(([k, v]) => `${v} ${k}`).join(', ')})`,
    `- Groups: ${c.groups}`,
    `- Palettes: ${c.palettes.CP} colour, ${c.palettes.IP} intensity (focus ${c.palettes.FP} and beam ${c.palettes.BP} not carried); presets: ${c.presets}`,
    `- Cues: ${c.cues} read, ${c.looks} base looks, ${c.overlays} overlays, ${c.cuesSkipped} skipped (no patched fixture, or no levels and no label)`,
    `- Operator-page looks: ${c.namedLooks}; triggers: ${c.triggers ?? 0}`,
    `- Subs: ${c.subs.carried} carried as HTP overlays, ${c.subs.inhibitive} inhibitive not carried`,
    `- Effects in the show: ${c.effects}, ${c.hits ?? 0} carried as hit FX; macros: ${c.macros} (not carried; the map's triggers stand in for the ones RossTalk fires)`,
    ``,
    `## Fixture types`,
    ``,
    `| Eos type | Fixtures | Footprint | CCT range | DMX layout from |`,
    `|---|---|---|---|---|`,
    ...prof,
    ``,
    `## Home palette`,
    ``,
    ...home,
    c.homePalette.homePreset ? `- Per-fixture homes from ${c.homePalette.homePreset}: ${c.homePalette.fixturesFromHomePreset} fixtures` : '- No "home" preset in the show',
    ``,
    `## Home levels and SAFE (work look)`,
    ``,
    ...(blk(S.home).length ? ['Home (rest levels when no look sets them):', ...blk(S.home)] : ['- No home levels beyond the palette']),
    ...(blk(S.safe).length ? ['', 'SAFE:', ...blk(S.safe)] : ['- SAFE does nothing in this show']),
    ``,
    `## Hits (FX)`,
    ``,
    ...(hits.length ? hits : ['- None']),
    ``,
    `## Did not carry over`,
    ``,
    list(report.unmapped) || '- Nothing',
    ``,
    `## Notes`,
    ``,
    list(report.notes) || '- None',
    ``,
    `## Questions`,
    ``,
    list(report.questions.map(q => q.text)) || '- None',
    ``,
    `## Check`,
    ``,
    `${report.check.errors.length} errors, ${report.check.warnings.length} warnings when the show loads.`,
    ...report.check.errors.map(e => `- error: ${e}`),
    ...report.check.warnings.slice(0, 50).map(w => `- warning: ${w}`),
    '',
  ];
  return lines.join('\n');
}
