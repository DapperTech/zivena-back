# Cotizaciones públicas y kits

## Modelo

- `groups[]`: grupos de kit (`id`, `title`, `description`, `selection: single | multiple`).
- `products[].groupId`: la partida es una **opción** del grupo. Las opciones no suman al subtotal.
- `products[].lineId`: identificador estable de la partida (lo asigna el servidor si falta).
- `products[].pricing`: costo interno (`unitCost`, `source`, `reference`, `updatedAt`) para la integración de precios de proveedor. Nunca se publica.
- `showPrices`: si la versión emitida muestra precios. `POST /api/v1/quotations/:id/generate { expectedVersion, showPrices: false }` emite sin exigir precios.
- `publication`: liga pública (`token`, `enabled`, vistas, último aviso, última selección).
- `selections[]` (no se selecciona por defecto, se guardan las últimas 30): elecciones enviadas por el cliente.

Un pedido no puede confirmarse mientras la revisión aprobada tenga opciones de kit.

## Endpoints del ERP (auth)

- `POST /api/v1/quotations/:id/public-link { expectedVersion, enabled?, regenerate? }`
- `POST /api/v1/quotations/:id/notify { expectedVersion, message? }`: encola el correo "Actualizamos tu cotización" (Brevo, solo en producción).

## Endpoints públicos

- `GET /api/v2/quotes/:token`: la última revisión **emitida** (nunca el borrador), sin SKU de proveedor ni costos. Registra la vista.
- `POST /api/v2/quotes/:token/selection { revision, items: [{ lineId, quantity? }], comment?, contactName? }`: responde 409 si la cotización cambió de revisión. Avisa al ejecutivo asignado.

La liga pública es `${PUBLIC_SITE_URL}/propuesta#<token>`. El token va en el hash para que no llegue a logs ni a `Referer`.

Índice: `npm run migrate:commercial-indexes` crea `publication.token_1`.

## Respuestas del cliente

- `GET /api/v1/quotations/pending-responses` → `{ count, items: [{ id, folio, contactName, company?, lastSelectionAt }] }`: cotizaciones con una selección del cliente sin revisar (ventas solo ve las suyas).
- `POST /api/v1/quotations/:id/selection-seen` marca la respuesta como vista (`publication.selectionSeenAt`) sin cambiar `version`.
- El resumen de la lista trae `pendingResponse` y `lastSelectionAt`.
- Índice nuevo `publication.lastSelectionAt_1` en `migrate:commercial-indexes`.
