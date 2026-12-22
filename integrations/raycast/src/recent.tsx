import { basename } from "node:path";
import { Action, ActionPanel, Icon, List } from "@raycast/api";
import { useEffect, useState } from "react";
import { buildDeepLink } from "./deeplink";
import { recentFiles } from "./spotlight";

/** Both empty states end with the same fix: the list is only what Spotlight has indexed. */
const checkIndexing = "In Terminal, run `mdutil -s /` to check indexing; if it is off, " +
  "run `sudo mdutil -i on /`, then reopen this command.";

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
      description={`${error ? "The Spotlight search (mdfind) failed or took over 10 seconds" : "Only Spotlight-indexed files appear here"}. ${checkIndexing}`} />
    {paths.map((path) => <List.Item key={path} icon={Icon.Document} title={basename(path)}
      subtitle={path} keywords={[path]} actions={<ActionPanel>
        <Action.OpenInBrowser title="Open in Ashlr MD" url={buildDeepLink(path)} />
      </ActionPanel>} />)}
  </List>;
}
