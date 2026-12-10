import hljs from 'highlight.js/lib/common';
import protobuf from 'highlight.js/lib/languages/protobuf';
import powershell from 'highlight.js/lib/languages/powershell';
import fsharp from 'highlight.js/lib/languages/fsharp';
import http from 'highlight.js/lib/languages/http';

for (const [name, language] of [['protobuf', protobuf], ['powershell', powershell], ['fsharp', fsharp], ['http', http]]) hljs.registerLanguage(name, language);

export default hljs;
