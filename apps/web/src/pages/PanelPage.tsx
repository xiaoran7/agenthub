import { useEffect, useState } from "react";
import { ConsoleEntryShell } from "../components/ConsoleEntryShell";
import { loadConfig, type PanelConfig } from "../lib/config";

export default function PanelPage() {
  const [config, setConfig] = useState<PanelConfig | undefined>(undefined);

  useEffect(() => {
    setConfig(loadConfig(window.localStorage));
  }, []);

  return <ConsoleEntryShell config={config} />;
}
