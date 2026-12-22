import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { resolveHoldToTalkGate } from '@/session/composerHoldToTalk';

it('keeps the native wait and refuse reasons in step with the reasons the screens send', () => {
  const swift = readFileSync(resolve(process.cwd(), 'modules/cindy-hold-to-talk/ios/CindyHoldToTalkModule.swift'), 'utf8');
  const reasons = (name: string) => {
    const match = new RegExp(`static let ${name}: Set<String> = \\[([^\\]]*)\\]`).exec(swift);
    return (match?.[1].match(/"([^"]+)"/g) ?? []).map((item) => item.slice(1, -1)).sort();
  };
  expect(reasons('waitingReasons')).toEqual(['sending', 'voiceStarting']);
  expect(reasons('decliningReasons')).toEqual(['draftNotEmpty', 'notEditable']);
  const idle = { editable: true, draftEmpty: true, voiceBusy: false, voiceStartPending: false, sending: false };
  const sent = [
    resolveHoldToTalkGate({ ...idle, editable: false }),
    resolveHoldToTalkGate({ ...idle, sending: true }),
    resolveHoldToTalkGate({ ...idle, draftEmpty: false }),
    resolveHoldToTalkGate({ ...idle, voiceBusy: true }),
    resolveHoldToTalkGate({ ...idle, voiceStartPending: true }),
  ].map((gate) => gate.blockedReason);
  const known = new Set([...reasons('waitingReasons'), ...reasons('decliningReasons'), 'voiceBusy']);
  expect(sent.filter((reason) => !known.has(reason!))).toEqual([]);
});
