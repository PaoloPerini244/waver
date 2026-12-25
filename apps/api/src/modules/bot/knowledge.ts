// Búsqueda en la información del negocio (`businesses.info_text`) para `buscar_info_del_negocio`:
// el texto se parte en pedazos (por títulos y párrafos) y se rankean por palabras, sin acentos y
// por raíz (sin plural ni terminación, 5 letras), con más peso a las palabras raras del texto (IDF) y a las
// que aparecen en el título del pedazo. Sin embeddings: el texto de un negocio es chico.

export interface Chunk {
  title: string | null;
  text: string;
}

/** Largo máximo de un pedazo: los párrafos más largos se cortan por oraciones. */
export const CHUNK_MAX = 700;
/** Cuántos pedazos devuelve como mucho la búsqueda. */
export const SEARCH_LIMIT = 3;

const STOPWORDS = new Set(
  (
    'que con por para los las del una uno unos unas como cual cuales cuando donde quien ' +
    'hay tiene tienen tenes puedo puede pueden podes hacen hace sus son esta estan esto ' +
    'ese esa eso pero mas muy tambien sobre entre sin desde hasta algo alguna alguno ' +
    'ustedes vos tu mi me te se le lo la el en de al y o a si no es ser hola quiero queria ' +
    'saber dime decime pregunta consulta'
  ).split(' '),
);

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** Raíces de las palabras que sirven para buscar (sin acentos, sin palabras vacías). */
export function terms(text: string): string[] {
  return (normalize(text).match(/[a-z0-9ñ]+/g) ?? [])
    .filter((w) => (w.length >= 3 || /\d/.test(w)) && !STOPWORDS.has(w))
    .map(stem);
}

/** Raíz corta: sin plural ni terminación de verbo o género, y como mucho 5 letras. */
function stem(word: string): string {
  if (/\d/.test(word)) return word;
  let w = word.length > 4 ? word.replace(/(es|s)$/, '') : word;
  if (w.length > 3) w = w.replace(/(ar|er|ir|[aeo])$/, '');
  return w.slice(0, 5);
}

function splitLong(paragraph: string): string[] {
  if (paragraph.length <= CHUNK_MAX) return [paragraph];
  const parts: string[] = [];
  let current = '';
  for (const sentence of paragraph.split(/(?<=[.!?])\s+/)) {
    if (current && current.length + sentence.length + 1 > CHUNK_MAX) {
      parts.push(current);
      current = '';
    }
    current = current ? `${current} ${sentence}` : sentence;
  }
  if (current) parts.push(current);
  return parts.flatMap((p) =>
    p.length <= CHUNK_MAX
      ? [p]
      : Array.from({ length: Math.ceil(p.length / CHUNK_MAX) }, (_, i) =>
          p.slice(i * CHUNK_MAX, (i + 1) * CHUNK_MAX),
        ),
  );
}

/**
 * Parte el texto en pedazos: una línea que empieza con `#` (o que termina en `:` y es corta) es
 * un título y se aplica a los párrafos que siguen; los párrafos se separan por líneas en blanco.
 */
export function chunkText(text: string): Chunk[] {
  const chunks: Chunk[] = [];
  let title: string | null = null;
  let lines: string[] = [];
  const flush = () => {
    const paragraph = lines.join('\n').trim();
    lines = [];
    if (paragraph) for (const part of splitLong(paragraph)) chunks.push({ title, text: part });
  };
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    const heading =
      /^#{1,6}\s+(.+)$/.exec(line)?.[1] ??
      (/^[^.!?]{2,60}:$/.test(line) ? line.slice(0, -1) : null);
    if (heading) {
      flush();
      title = heading.trim();
    } else if (!line) {
      flush();
    } else {
      lines.push(line);
    }
  }
  flush();
  return chunks;
}

/** Los pedazos que mejor responden la consulta, del más al menos parecido (vacío si ninguno). */
export function searchChunks(chunks: Chunk[], query: string, limit = SEARCH_LIMIT): Chunk[] {
  const wanted = [...new Set(terms(query))];
  if (wanted.length === 0 || chunks.length === 0) return [];
  const docs = chunks.map((c) => ({
    chunk: c,
    body: new Set(terms(c.text)),
    title: new Set(terms(c.title ?? '')),
  }));
  const idf = new Map(
    wanted.map((t) => {
      const n = docs.filter((d) => d.body.has(t) || d.title.has(t)).length;
      return [t, Math.log(1 + docs.length / (1 + n))];
    }),
  );
  return docs
    .map((d, i) => ({
      i,
      chunk: d.chunk,
      score: wanted.reduce(
        (sum, t) =>
          sum + (idf.get(t) ?? 0) * ((d.body.has(t) ? 1 : 0) + (d.title.has(t) ? 1.5 : 0)),
        0,
      ),
    }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, limit)
    .map((r) => r.chunk);
}
