# Handoff de Zivena para Saúl

Checkpoint del 4 de diciembre de 2026. Usar estas tres ramas como conjunto. Las ramas principales se conservan como base de integración.

| Repositorio | Rama | Commit de implementación |
| --- | --- | --- |
| `DapperTech/zivena-back` | `codex/cotizacion-desde-lead` | `175fa06` |
| `DapperTech/zivena-panel` | `codex/rediseno-panel-erp` | `fc62cd0` |
| `DapperTech/zivena` | `codex/cambios-rediseno-visual` | `ffc4d94` |

## Qué está listo

- **CRM.** Bandeja de solicitudes web, tablero con LexoRank y movimiento en la misma columna o entre columnas. El movimiento envía solo los campos de orden y etapa que corresponden. Guardar una ficha intacta la cierra sin registrar nueva actividad. Los cambios pendientes se protegen al cerrar, hacer clic fuera, cambiar de sección, volver atrás o recargar. La ficha muestra primero los datos comerciales y después los productos solicitados, con vista ampliada de imágenes.
- **Clientes y cotizaciones.** CRUD de clientes, historial de cotizaciones con estados y acceso al folio, y creación de cotizaciones desde cliente u oportunidad. Al crear desde una oportunidad se precargan contacto y productos y se conserva el vínculo. El editor activa la actualización de la ficha por defecto cuando el usuario puede editar ese cliente. La emisión conserva una copia por revisión y usa `expectedVersion` para evitar sobreescrituras concurrentes.
- **Reportes → Ventas.** Filtros de período, origen y responsable para administradores. Cada folio aporta su última revisión aprobada, incluso si después se abre un borrador. Las fechas usan el calendario de Cancún y los registros antiguos sin evento de aprobación llevan fecha aproximada. Los importes se agrupan por moneda. Ventas solo ve sus cotizaciones asignadas. El XLSX incluye todos los resultados filtrados, hasta 10,000 filas.
- **Catálogo y sitio.** El panel consulta productos paginados en el servidor. El catálogo público conserva su identidad `ZV-…`, filtros y rutas. Los formularios web envían solicitudes con clave de idempotencia. La ficha dinámica permite abrir productos recién publicados sin esperar una regeneración completa del HTML.

## Dónde continuar

- En el backend, consultar `src/modules/leads`, `src/modules/clients`, `src/modules/quotations`, `src/modules/reports` y `src/modules/websiteCatalog`. Ventas usa `GET /api/v1/reports/sales` y `GET /api/v1/reports/sales/export`.
- En el panel, las pantallas viven en `src/app/pages/zivena`. Las rutas están en `src/app.routes.ts` y el cliente HTTP en `src/app/core/api/zivena-api.service.ts`.
- En el sitio, seguir `src/services/leads/client.ts`, `src/components/landing/ContactForm.tsx`, `src/components/quote/QuotePage.tsx` y `src/pages/ficha-catalogo.astro`.

## Arranque y verificación

1. Usar Node 24. En el backend, ejecutar `npm ci` y `npm run dev` con Mongo de pruebas y Firebase del entorno de pruebas. Usar `.env.example` como referencia y mantener `AUTH_BYPASS=false`. Si se usa Firebase Auth Emulator, crear en el Mongo de pruebas los usuarios del panel con los UID correspondientes.
2. En el panel, ejecutar `npm ci` y `npm start`. El proxy del repo conecta el panel del puerto 4200 con el backend del 4000.
3. En el sitio, ejecutar `pnpm install --frozen-lockfile` y `pnpm dev`. `PUBLIC_API_MODE=mock` sirve para probar formularios. Para la integración, apuntar `PUBLIC_API_BASE_URL` y `PUBLIC_CATALOG_API_BASE_URL` a la API local. El fixture `scripts/ci-catalog.mjs` permite construir el sitio con un catálogo sintético. Ese build regenera los archivos de SEO y redirecciones, así que conviene correrlo en una copia aislada.
4. En este checkpoint pasaron 26 pruebas del backend, 28 del panel más 4 del arranque y 194 del sitio, con una omitida. La suite del sitio pasó con `pnpm test --maxWorkers=2` tras un timeout del calendario al ejecutar pruebas en paralelo. También pasaron el typecheck del backend, el chequeo de Astro, el build del sitio con fixture y las pruebas de navegador del reporte con datos sintéticos.

## Producción y pendientes

- El último despliegue verificado sirve la API `zivena-api-reporte-ventas-20261204` en Cloud Run (`us-central1`), el panel en Firebase Hosting `06b6a0fa5d0f8b60` y el sitio público en `73c943e4c7318cbd`. Para revertir el reporte, las referencias anteriores compatibles son la revisión `zivena-api-auditoria-20261204` y la versión de panel `acd4242c7ba8b945`.
- El despliegue comercial previo respaldó Atlas, probó la restauración y aplicó los índices comerciales. Si un cambio futuro necesita índices nuevos, seguir [el runbook](commercial-release.md) y validar primero en una restauración. Usar datos de prueba para los flujos de escritura y cuidar los leads reales. Dapper ERP sirve como referencia de solo lectura.
- **Brevo pendiente.** El código, la cola y la deduplicación están listos. Falta configurar `BREVO_API_KEY` como secreto, confirmar el remitente y probar la entrega. Mantener la clave fuera de Git.
- **Siguiente publicación del sitio.** La versión pública vigente combinó las páginas comerciales nuevas con los archivos de catálogo y SEO que ya estaban en Hosting. Comparar esa base con un build completo de la rama antes de reemplazar el sitio entero.
