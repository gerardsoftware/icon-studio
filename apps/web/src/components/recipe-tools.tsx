import { CheckIcon, CopyIcon } from 'lucide-react';
import { useEffect, useState } from 'react';

import { IconButton, Section } from '#components/controls';
import type { planRecipeExport } from '#studio/recipe-export';

export function RecipeTools({
  output,
  onError,
}: {
  readonly output: ReturnType<typeof planRecipeExport>;
  readonly onError: (message: string) => void;
}) {
  return (
    <Section title="CLI Commands">
      <p className="text-xs text-muted-foreground">
        Run beside icon.json{output.zip ? ' after extracting the ZIP' : ''}.
      </p>
      <Command action="Validate" command="npm exec -- icon-studio validate icon.json" onError={onError} />
      <Command action="Build" command="npm exec -- icon-studio build icon.json" onError={onError} />
    </Section>
  );
}

function Command({
  action,
  command,
  onError,
}: {
  readonly action: string;
  readonly command: string;
  readonly onError: (message: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = window.setTimeout(() => setCopied(false), 1200);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch {
      onError('Could not copy the command. Select the text and copy it manually.');
    }
  }
  return (
    <div className="flex items-center gap-2 rounded-lg border bg-muted/40 py-1.5 pr-1 pl-2.5">
      <code className="min-w-0 flex-1 text-xs leading-5 select-all">{command}</code>
      <IconButton label={copied ? 'Copied' : 'Copy ' + action + ' Command'} onClick={() => void copy()}>
        {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
      </IconButton>
    </div>
  );
}
