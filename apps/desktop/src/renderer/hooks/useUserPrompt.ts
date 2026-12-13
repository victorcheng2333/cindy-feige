import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

import {
  getUserPrompt,
  saveUserPrompt,
  setUserPrompt,
  subscribeUserPrompt,
} from '@/lib/userPromptStore';

export function useUserPrompt(): {
  value: string;
  ownerKey: string;
  setValue: (next: string) => Promise<void>;
  saveValue: (next: string) => Promise<void>;
} {
  const [value, setValueState] = useState<string>(getUserPrompt);

  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const setValue = useCallback(async (next: string) => {
    if (!isDataOwnerGenerationCurrent(owner)) throw new Error('USER_PROMPT_OWNER_CHANGED');
    const result = await setUserPrompt(next, value, () => isDataOwnerGenerationCurrent(owner));
    if (result === 'conflict') throw new Error('USER_PROMPT_CONFLICT');
  }, [owner, value]);

  const saveValue = useCallback((next: string) => saveUserPrompt(next), []);

  useEffect(() => subscribeUserPrompt(setValueState), []);

  return { value, setValue, saveValue, ownerKey: JSON.stringify([owner.dataOwnerId, owner.generation]) };
}
