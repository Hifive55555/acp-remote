import { useEffect, useState } from "react";
import App from "./App";
import { closeTutorial } from "./features/tutorial/store";

export default function Root() {
  const [preview, setPreview] = useState<{id: string} | null>(null);
  useEffect(() => window.acpRemote?.onPluginPreview?.(id => {
    closeTutorial();
    setPreview({id});
  }), []);
  return <App preview={preview} />;
}
