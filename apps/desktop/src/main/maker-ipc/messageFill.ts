const HAN = /\p{Script=Han}/u;
const LATIN_OR_DIGIT = /[A-Za-z0-9]/;

export function fillMessage(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (placeholder: string, name: string, offset: number) => {
    if (!Object.hasOwn(values, name)) return placeholder;
    const value = values[name];
    const before = template[offset - 1] ?? '';
    const after = template[offset + placeholder.length] ?? '';
    const lead = HAN.test(before) && LATIN_OR_DIGIT.test(value[0] ?? '') ? ' ' : '';
    const trail = HAN.test(after) && LATIN_OR_DIGIT.test(value.at(-1) ?? '') ? ' ' : '';
    return `${lead}${value}${trail}`;
  });
}
