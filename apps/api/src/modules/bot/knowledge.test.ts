import { describe, expect, it } from 'vitest';
import { CHUNK_MAX, chunkText, searchChunks, terms } from './knowledge.ts';

const INFO = `# Formas de pago
Aceptamos efectivo, transferencia y tarjetas de débito y crédito (hasta 3 cuotas sin interés).

# Cancelaciones
Podés cancelar sin cargo hasta 24 horas antes desde el enlace del mail.

Si llegás más de 15 minutos tarde, puede que tengamos que reprogramar el turno.

Estacionamiento:
Hay un estacionamiento con descuento a media cuadra, en Corrientes 1250.

# Chicos
Cortamos el pelo a niños desde los 3 años, siempre con un adulto.`;

describe('chunkText', () => {
  it('parte por títulos y párrafos', () => {
    const chunks = chunkText(INFO);
    expect(chunks.map((c) => c.title)).toEqual([
      'Formas de pago',
      'Cancelaciones',
      'Cancelaciones',
      'Estacionamiento',
      'Chicos',
    ]);
    expect(chunks[2]?.text).toMatch(/15 minutos tarde/);
  });

  it('corta los párrafos largos sin pasarse del máximo', () => {
    const long = Array.from({ length: 40 }, (_, i) => `Oración número ${i} de prueba.`).join(' ');
    const chunks = chunkText(long);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.text.length <= CHUNK_MAX)).toBe(true);
  });

  it('texto vacío: sin pedazos', () => {
    expect(chunkText('  \n\n ')).toEqual([]);
  });
});

describe('searchChunks', () => {
  const chunks = chunkText(INFO);
  const first = (q: string) => searchChunks(chunks, q)[0]?.title;

  it('encuentra por otras formas de la palabra y sin acentos', () => {
    expect(first('¿puedo pagar con tarjeta?')).toBe('Formas de pago');
    expect(first('como cancelo un turno')).toBe('Cancelaciones');
    expect(first('donde puedo estacionar el auto')).toBe('Estacionamiento');
    expect(first('atienden a ninos?')).toBe('Chicos');
  });

  it('pone primero el pedazo con más palabras de la consulta', () => {
    expect(searchChunks(chunks, 'llego tarde al turno')[0]?.text).toMatch(/tarde/);
  });

  it('sin coincidencias o solo palabras vacías: nada', () => {
    expect(searchChunks(chunks, 'receta de milanesas')).toEqual([]);
    expect(searchChunks(chunks, 'hola, que tal?')).toEqual([]);
  });

  it('devuelve como mucho el límite', () => {
    expect(searchChunks(chunks, 'turno', 1)).toHaveLength(1);
  });
});

describe('terms', () => {
  it('saca acentos, plurales y terminaciones', () => {
    expect(terms('Cancelación')).toEqual(terms('cancelar'));
    expect(terms('pagos')).toEqual(terms('pagar'));
  });
});
