import Anthropic from '@anthropic-ai/sdk';
import { NextRequest, NextResponse } from 'next/server';

const PROMPT = (tipoLabel: string) => `Analizá este documento que es una ${tipoLabel}. Extraé la siguiente información y respondé SOLO en formato JSON sin markdown:
{
  "fecha": "YYYY-MM-DD o null si no encontrás",
  "fechaTexto": "la fecha tal como aparece en el documento",
  "items": ["lista de medicamentos, productos o servicios mencionados, en minúsculas"],
  "monto": "monto total si aparece, o null",
  "paciente": "nombre del paciente si aparece, o null",
  "medico": "nombre del médico si aparece, o null",
  "descripcion": "descripción breve del contenido en 1 oración"
}
Si hay fechas escritas a mano (en lapicera), priorizalas sobre las impresas.
Si no podés leer bien el documento, devolvé los campos que puedas con null en los demás.`;

export async function POST(req: NextRequest) {
  try {
    const { imageBase64, mediaType, tipo, apiKey } = await req.json();
    const key = apiKey || process.env.ANTHROPIC_API_KEY;
    if (!key) return NextResponse.json({ success: false, error: 'API key requerida' }, { status: 400 });
    const client = new Anthropic({ apiKey: key });

    const tipoLabel = tipo === 'receta' ? 'receta médica' : 'ticket/comprobante de compra';
    const isPDF = mediaType === 'application/pdf';

    // PDFs: usar el bloque "document", imágenes: bloque "image"
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const docBlock: any = isPDF
      ? {
          type: 'document',
          source: {
            type: 'base64',
            media_type: 'application/pdf',
            data: imageBase64,
          },
        }
      : {
          type: 'image',
          source: {
            type: 'base64',
            media_type: mediaType,
            data: imageBase64,
          },
        };

    const response = await client.messages.create({
      model: 'claude-opus-4-5',
      max_tokens: 512,
      messages: [
        {
          role: 'user',
          content: [
            docBlock,
            { type: 'text', text: PROMPT(tipoLabel) },
          ],
        },
      ],
    });

    const text = (response.content[0] as { type: string; text: string }).text;
    const data = JSON.parse(text);
    return NextResponse.json({ success: true, data });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 });
  }
}
