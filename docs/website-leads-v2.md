# Leads del nuevo sitio Zivena - API v2

Documento de integración para Jorge. El formulario del sitio envía datos al backend; **nunca** se conecta directamente a MongoDB ni usa credenciales del panel.

## Endpoint

```text
POST https://zivena-ap.web.app/api/v2/leads
Content-Type: application/json
Origin: https://www.zivena.mx
```

No requiere token de Firebase ni clave pública. El backend permite solicitudes CORS desde `https://www.zivena.mx` (origen exacto, con `www`). Es un endpoint público, no un endpoint de administración. En desarrollo local se puede usar `http://localhost:4000/api/v2/leads`, siempre que el origen del frontend esté en `ALLOWED_ORIGINS` del backend.

## Contacto general

Usa `type: "contact"`. Se exige `name` y **al menos uno** entre `email` y `phone`. `message` y `company` son opcionales. Omite las propiedades opcionales vacías en lugar de enviarlas como `""`.

```json
{
  "type": "contact",
  "requestId": "40ab86d3-2d35-4387-811d-9417e2219bc4",
  "name": "Ana Ruiz",
  "email": "ana@ejemplo.com",
  "phone": "9981234567",
  "company": "Ejemplo SA de CV",
  "message": "Quiero conocer opciones de regalos para un evento."
}
```

El backend crea una tarjeta nueva en la etapa **Nuevos** del CRM, con fuente **Contacto web**. **No** crea borrador de cotización. La asignación a un ejecutivo se hace después desde el panel.

## Solicitud de cotización

Usa `type: "quotation"`. Se exigen `name`, `email`, `phone` y al menos un producto. El backend crea la tarjeta del CRM en **Nuevos** y un borrador de cotización vinculado, con precios iniciales en cero para que Ventas los complete. No genera ni envía la cotización automáticamente.

```json
{
  "type": "quotation",
  "requestId": "95f82ce4-49ff-491b-8052-d00c51f6aa83",
  "consent": { "accepted": true, "acceptedAt": "2026-11-24T15:20:00-05:00", "version": "zivena-privacidad-v1" },
  "name": "Jorge Salazar",
  "email": "jorge@ejemplo.com",
  "phone": "9981234567",
  "company": "Ejemplo SA de CV",
  "message": "Necesitamos impresión a una tinta.",
  "deadline": "2026-11-30T18:00:00-05:00",
  "products": [
    {
      "sku": "TAZ077",
      "name": "Taza cerámica",
      "quantity": 100,
      "productId": "opcional-id-del-catalogo",
      "technique": "Serigrafía",
      "variantId": "taza-azul",
      "variant": "Azul",
      "imageUrl": "https://ejemplo.com/taza.jpg"
    }
  ]
}
```

Por producto, `sku`, `name` y `quantity` son obligatorios. `quantity` debe ser entero positivo. `productId`, `technique`, `variantId`, `variant` e `imageUrl` son opcionales. Los precios se agregan en el panel. El arreglo acepta de 1 a 100 productos. `deadline`, si se incluye, debe ser una fecha ISO 8601 con zona horaria. Para solicitudes sin producto, usa el tipo `contact`.

## Respuesta

HTTP `201 Created` para ambos casos. La respuesta **no** devuelve los datos personales:

```json
{
  "success": true,
  "data": {
    "id": "id-de-la-oportunidad",
    "type": "contact",
    "status": "received",
    "reference": "SOL-E2219BC4AB"
  }
}
```

Para `quotation`, `reference` contiene el folio ZIV y `quotationId` el ID del borrador vinculado. Usar `reference` como comprobante visible para el cliente.

Errores siguen `{ "success": false, "error": { "code": "...", "message": "...", "details": ... } }`:

| HTTP | Código | Cuándo |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Faltan campos, tipo/fecha/correo inválidos, campos no reconocidos o `products` incorrecto. |
| 400 | `INVALID_JSON` | JSON mal formado. |
| 409 | `CONFLICT` | La clave ya se usó para otra solicitud. |
| 429 | `RATE_LIMITED` | Más de 10 solicitudes por IP en 15 minutos. Respeta `Retry-After`/`RateLimit` cuando estén presentes. |
| 500 | `INTERNAL_ERROR` | Fallo temporal del servidor o base de datos. |

El límite del cuerpo JSON es 1 MB. Deshabilitar el botón mientras espera respuesta. Generar un UUID para `requestId` y reutilizarlo si se reintenta la misma solicitud tras un fallo o respuesta perdida. El backend devuelve el mismo comprobante y completa el borrador pendiente cuando procede. El formato sin `requestId` se conserva para integraciones anteriores y carece de esta garantía. El límite de solicitudes se aplica por instancia de Cloud Run.

Enviar `consent` cuando el cliente acepte el aviso de privacidad. Las solicitudes nuevas con `requestId` generan aviso comercial. Si incluyen consentimiento y correo, también generan acuse al cliente. [Operación de Brevo](commercial-release.md)

## Ejemplo en el frontend

```ts
async function enviarLead(payload: Record<string, unknown>) {
  const response = await fetch('https://zivena-ap.web.app/api/v2/leads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message ?? 'No se pudo enviar la solicitud');
  return result.data; // { id, type, status, reference, quotationId? }
}
```

## Prueba manual

```bash
curl -i -X POST 'http://127.0.0.1:4007/api/v2/leads' \
  -H 'Content-Type: application/json' \
  -d '{"type":"contact","requestId":"40ab86d3-2d35-4387-811d-9417e2219bc4","name":"Prueba de integración","email":"prueba@example.test","message":"Verificar recepción"}'
```

Usar una instancia explícitamente conectada a Mongo de QA. Verificar CORS enviando el formulario desde el origen del sitio de prueba en un navegador.

## Notas para el mapeo

- Se recortan espacios en textos; el correo se guarda en minúsculas.
- Los campos no listados se rechazan. No envíes `stage`, `priority`, `source`, `assignedTo`, `metadata` ni `unitPrice` desde el navegador.
- El backend fija `stage: "new"`, `priority: "medium"` y el canal `zivena.mx`.
- La ruta antigua `POST /api/v1/leads/website` sigue disponible para compatibilidad, pero el sitio nuevo debe usar `/api/v2/leads`.
