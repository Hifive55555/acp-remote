import { flowchart } from "@mermaid-js/diagram-flowchart";
import { createMermaid } from "@mermaid-js/mermaid-base";

// Only the flowchart plugin ships. The caller loads this module on demand.
const mermaid = createMermaid();
mermaid.initialize({
  startOnLoad: false,
  securityLevel: "stricter",
  linkSchemes: [],
  imageLabels: false,
  suppressErrorRendering: true,
  limits: { maxSourceLength: 15_000, maxEdges: 250, maxNodes: 250 },
  output: { cssVariables: false },
});
const ready = mermaid.registerPlugins([flowchart]);
let renderSequence = 0;

export async function renderFlowchart(source: string, dark: boolean) {
  await ready;
  renderSequence = (renderSequence + 1) % 1_000_000;
  return mermaid.render(`chat-flowchart-${renderSequence}`, source, {
    config: { theme: dark ? "dark" : "default" },
  });
}
