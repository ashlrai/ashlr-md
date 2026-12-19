import { basename } from "node:path";
import { Action, ActionPanel, Icon, List } from "@raycast/api";
import { useEffect, useState } from "react";
import { buildDeepLink } from "./deeplink";
import { recentFiles } from "./spotlight";

export default function Command() {
  const [paths, setPaths] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    recentFiles().then((files) => { if (active) setPaths(files); })
      .catch(() => { if (active) setError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  return <List isLoading={loading} searchBarPlaceholder="Search recent Markdown files">
    <List.EmptyView title={error ? "Could not read Spotlight results" : "No Markdown files found"}
      description={error ? "Check Spotlight is enabled, then reopen this command." : "Only Spotlight-indexed Markdown files appear here."} />
    {paths.map((path) => <List.Item key={path} icon={Icon.Document} title={basename(path)}
      subtitle={path} keywords={[path]} actions={<ActionPanel>
        <Action.OpenInBrowser title="Open in Ashlr MD" url={buildDeepLink(path)} />
      </ActionPanel>} />)}
  </List>;
}
