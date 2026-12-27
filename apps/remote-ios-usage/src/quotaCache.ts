import { File, Paths } from "expo-file-system";

const cacheFile = () => new File(Paths.document, "quota-accounts-v1.json");

export function readQuotaCache(ownerId: string): string | null {
  try {
    const file = cacheFile();
    if (!file.exists) return null;
    const saved = JSON.parse(file.textSync());
    return saved?.ownerId === ownerId && typeof saved.value === "string" ? saved.value : null;
  } catch {
    return null;
  }
}

export function writeQuotaCache(ownerId: string, value: string) {
  try {
    cacheFile().write(JSON.stringify({ ownerId, value }));
  } catch {
    return;
  }
}

export function deleteQuotaCache() {
  try {
    const file = cacheFile();
    if (file.exists) file.delete();
  } catch {
    return;
  }
}
