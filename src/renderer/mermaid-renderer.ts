import { traceErrorHeadlineRule, traceParagraphIndent } from '../shared/trace-analysis';
import { displayAnnotationText } from '../shared/display-annotations';

let engine: Promise<typeof import('mermaid')['default']> | undefined;
let nextDiagram = 0;

async function mermaidEngine() {
  return engine ||= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      htmlLabels: false,
      layout: 'dagre',
      maxTextSize: 50_000,
      maxEdges: 500,
      fontFamily: 'Microsoft YaHei, Arial, sans-serif',
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'suppressErrorRendering', 'htmlLabels', 'layout', 'fontFamily'],
      flowchart: { htmlLabels: false, useMaxWidth: false },
      theme: 'neutral',
    });
    return mermaid;
  }).catch(error => { engine = undefined; throw error; });
}

export async function renderMermaid(source: string) {
  if (source.length > 50_000) throw new Error('图表内容过长，请拆分后查看');
  const displaySource = displayAnnotationText(source);
  const mermaid = await mermaidEngine();
  const container = document.createElement('div');
  container.style.cssText = 'position:absolute;left:-100000px;top:0;width:1200px;visibility:hidden;pointer-events:none';
  document.body.append(container);
  try {
    const traceGraph = displaySource.includes(traceErrorHeadlineRule);
    // Reserve room for bold headings before layout, including any wrapped title lines.
    const layoutSource = traceGraph ? displaySource.replace(traceErrorHeadlineRule, '.node.traceError .text-inner-tspan { font-weight: bold; }') : displaySource;
    const { svg } = await mermaid.render('workbench-diagram-' + ++nextDiagram, layoutSource, container);
    if (!traceGraph) return svg;
    const drawing = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const errors = drawing.querySelectorAll('.node.traceError');
    if (!errors.length) return svg;
    for (const card of errors) {
      let inBody = false;
      for (const row of card.querySelectorAll('.text-outer-tspan')) {
        inBody ||= row.textContent.startsWith(traceParagraphIndent);
        if (!inBody) continue;
        for (const span of row.querySelectorAll<SVGTSpanElement>('.text-inner-tspan')) span.style.fontWeight = 'normal';
      }
    }
    return new XMLSerializer().serializeToString(drawing.documentElement);
  } finally { container.remove(); }
}
