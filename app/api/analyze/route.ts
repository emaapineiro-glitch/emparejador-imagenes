import Anthropic from '@anthropic-ai/sdk';
import { NextRequest, NextResponse } from 'next/server';

export async function POST(req: NextRequest) {
  try {
    const { imageBase64, mediaType, tipo, apiKey } = await req.json();
    const key = apiKey || process.env.ANTHROPIC_API_KEY;
    if (!key) return NextResponse.json({ success: false, error: 'API key requerida' }, { status: 400 });
    const client = new Anthropic({ apiKey: key });

    const tipoLabel = tipo === 'receta' ? 'receta médica' : 'ticket/comprobante de compra';

    const response = await client.messages.create({
      model: 'claude-opus-4-5',
      max_tokens: 512,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: mediaType,
                data: imageBase64,
              },
            },
            {
              type: 'text',
              text: `Analizá esta imagen que es una ${tipoLabel}. Extraé la siguiente información y respondé SOLO en formato JSON sin markdown:
{
  "fecha": "YYYY-MM-DD o null si no encontrás",
  "fechaTexto": "la fecha tal como aparece en el documento",
  "items": ["lista de medicamentos, productos o servicios mencionados, en minúsculas"],
  "monto": "monto total si aparece, o null",
  "paciente": "nombre del paciente si aparece, o null",
  "medico": "nombre del médico si aparece, o null",
  "descripcion": "descripción breve del contenido en 1 oración"
}
Si no podés leer bien la imagen, devolvé los campos que puedas con null en los demás.`,
            },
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
