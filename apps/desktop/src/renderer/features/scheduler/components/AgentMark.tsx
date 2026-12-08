import { AntigravityMark } from '@/components/icons/AntigravityMark';
import { CodexMark } from '@/components/icons/CodexMark';
import { ClaudeMark } from '@/components/icons/ClaudeMark';
import { PiMark } from '@/components/icons/PiMark';
import type { ScheduleAgentKind } from '@cindy/maker-scheduler';
import { PluginEngineIcon } from '@/components/icons/PluginEngineIcon';

interface Props {
  agentKind: ScheduleAgentKind;
  size?: number;
  className?: string;
}

export function AgentMark({ agentKind, size = 14, className }: Props) {
  if (agentKind === 'antigravity') return <AntigravityMark size={size} className={className} />;
  if (agentKind === 'acp') return <PluginEngineIcon size={size} className={className ?? 'text-current'} />;
  if (agentKind === 'codex') return <CodexMark size={size} className={className} />;
  if (agentKind === 'pi') return <PiMark size={size} className={className} />;
  return <ClaudeMark size={size} className={className} />;
}
