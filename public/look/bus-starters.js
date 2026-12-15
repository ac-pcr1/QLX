// FX bus starter recipes — keep in sync with src/look/bus-starters.js / examples/news-studio.qlx.json
window.QLX_BUS_STARTERS = spaceId => {
  const space = String(spaceId || 'main');
  return {
    'intensity-pulse': {
      name: 'Intensity pulse', space, kind: 'pulse', targets: [],
      param: 'intensity', shape: 'sine', low: 0, high: 100, period: 1.5, spread: 0, in: 0.5, out: 1,
    },
    'strobe-pulse': {
      name: 'Strobe pulse', space, kind: 'pulse', targets: [],
      param: 'intensity', shape: 'square', low: 0, high: 100, period: 0.35, spread: 0, in: 0, out: 0.25,
    },
    'color-wash': {
      name: 'Color wash', space, kind: 'wash', targets: [],
      param: 'hue', shape: 'sine', low: 200, high: 240, period: 18, spread: 0, in: 1, out: 1.5, exclusive: 'color-wash',
    },
    'step-chase': {
      name: 'Step chase', space, kind: 'chase', targets: [],
      steps: [
        { intensity: 100 },
        { intensity: 0 },
        { intensity: 100, hue: 220, sat: 80 },
        { intensity: 0, weight: 0.5 },
      ],
      period: 1.25, fade: 15, spread: 100, direction: 'forward', in: 0.35, out: 0.75,
    },
    'rainbow-chase': {
      name: 'Rainbow chase', space, kind: 'chase', targets: [],
      steps: [
        { intensity: 100, hue: 0, sat: 100 },
        { intensity: 100, hue: 120, sat: 100 },
        { intensity: 100, hue: 240, sat: 100 },
      ],
      period: 2, fade: 25, spread: 100, direction: 'forward', in: 0.5, out: 1,
    },
    'bounce-chase': {
      name: 'Bounce chase', space, kind: 'chase', targets: [],
      steps: [
        { intensity: 100, hue: 220, sat: 85 },
        { intensity: 50, hue: 220, sat: 50 },
      ],
      period: 1.5, fade: 30, spread: 80, direction: 'bounce', in: 0.5, out: 1,
    },
  };
};