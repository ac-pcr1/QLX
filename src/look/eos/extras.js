// QLX Eos import: triggers from the map file, and the import report as Markdown.

// map.triggers: { rosstalk: { "<text>": [step...] }, gpi: { "1": [...] }, closures: {...} }. A step is a look id
// (fire), an overlay id (in), "-<group>" (take out the overlays of that exclusive group) or a command object.
export function applyTriggers(doc, report, triggers) {
  const space = Object.keys(doc.spaces)[0];
  const groupOf = g => Object.entries(doc.overlays).filter(([, O]) => O.exclusive === g).map(([id]) => id);
  let n = 0;
  for (const sect of ['gpi', 'rosstalk', 'closures']) for (const [k, steps] of Object.entries(triggers[sect] || {})) {
    const cmds = [];
    for (const s of [].concat(steps)) {
      if (s && typeof s === 'object') cmds.push(s);
      else if (typeof s === 'string' && s.startsWith('-')) {
        const ids = groupOf(s.slice(1));
        if (!ids.length) report.unmapped.push(`Trigger ${sect} "${k}": no overlays in group ${s.slice(1)}`);
        for (const id of ids) cmds.push({ op: 'overlay', space, overlay: id, on: false });
      } else if (doc.looks[s]) cmds.push({ op: 'fire', space, look: s });
      else if (doc.overlays[s]) cmds.push({ op: 'overlay', space, overlay: s, on: true });
      else report.unmapped.push(`Trigger ${sect} "${k}": no look or overlay "${s}"; step left out`);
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
  const prof = Object.entries(report.profiles).map(([t, I]) => `| ${t} | ${Object.values(doc.fixtures).filter(f => f.profile === I.pid).length} | ${I.footprint} | ${I.source} |`);
  const home = Object.entries(c.homePalette.types).map(([t, s]) => `- ${t}: ${s}`);
  const lines = [
    `# Eos import report`,
    ``,
    `Source: ${file}${map ? `, map ${map}` : ''}. Show: ${doc.name}, space ${Object.keys(doc.spaces)[0]}.`,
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
    `- Effects in the show: ${c.effects}; macros: ${c.macros} (neither carried)`,
    ``,
    `## Fixture types`,
    ``,
    `| Eos type | Fixtures | Footprint | DMX layout from |`,
    `|---|---|---|---|`,
    ...prof,
    ``,
    `## Home palette`,
    ``,
    ...home,
    c.homePalette.homePreset ? `- Per-fixture homes from ${c.homePalette.homePreset}: ${c.homePalette.fixturesFromHomePreset} fixtures` : '- No "home" preset in the show',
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
