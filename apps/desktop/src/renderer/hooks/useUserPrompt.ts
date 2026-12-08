import { useCallback, useEffect, useState } from 'react';

import {
  getUserPrompt,
  saveUserPrompt,
  setUserPrompt,
  subscribeUserPrompt,
} from '@/lib/userPromptStore';

export function useUserPrompt(): {
  value: string;
  setValue: (next: string) => void;
  saveValue: (next: string) => Promise<void>;
} {
  const [value, setValueState] = useState<string>(getUserPrompt);

  const setValue = useCallback((next: string) => {
    setUserPrompt(next);
  }, []);

  const saveValue = useCallback((next: string) => saveUserPrompt(next), []);

  useEffect(() => subscribeUserPrompt(setValueState), []);

  return { value, setValue, saveValue };
}
