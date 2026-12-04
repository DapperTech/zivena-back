# Operación y publicación comercial de Zivena

## Publicación del 4 de diciembre de 2026

Se tomó una copia lógica consistente de `zivena` en Atlas antes de crear los índices comerciales. `mongorestore` restauró 12,572 documentos en siete colecciones a un MongoDB local. Se cotejaron los hashes BSON, los índices originales y los vínculos entre oportunidades y cotizaciones. La migración de índices pasó en esa copia antes de ejecutarse en Atlas.

El backend activo se integró con el código de producción recuperado de Cloud Run, incluidas la identidad pública del catálogo, las fotos y los filtros. En el sitio se reutilizó la versión vigente de Hosting y se sustituyeron los componentes de contacto, cotización y confirmación. Se agregó la ficha de catálogo bajo demanda. El resto del sitio siguió sirviendo los archivos vigentes. Un build completo del sitio desde Git requiere incorporar primero los cambios de catálogo publicados después del último commit disponible.

| Componente | Activo | Versión anterior |
| --- | --- | --- |
| Cloud Run | `zivena-api-auditoria-20261204` | `zivena-api-filtros-movil-20261124` |
| Panel Firebase Hosting | `acd4242c7ba8b945` | `7b02cbaf371396a1` |
| Sitio Firebase Hosting | `73c943e4c7318cbd` | `d7177337a5d86931` |

Las pruebas de envío de solicitudes utilizaron la restauración local. Brevo sigue pendiente de incorporar `BREVO_API_KEY` como secreto del backend.

## Preparar la versión

1. Identificar las revisiones de `zivena-back`, `zivena-panel` y `zivena` que se van a publicar. Ejecutar los tres flujos de CI con Node 24 y los archivos de bloqueo del repositorio.
2. Configurar el backend con `MONGO_URI`, `MONGO_DB_NAME`, el proyecto de Firebase de ese ambiente, `AUTH_BYPASS=false` y los orígenes permitidos. Reservar `NODE_ENV=production` para la ejecución de servicio. Usar `/api/v1/health` como señal de proceso y `/api/v1/ready` para comprobar acceso a Mongo.
3. Restaurar el respaldo más reciente en un ambiente aislado. Comparar cantidades de leads, productos solicitados, clientes y cotizaciones. Abrir una muestra de vínculos desde el panel y comparar una revisión emitida. Registrar el tiempo de recuperación y el momento de corte del respaldo.
4. Ejecutar `npm run migrate:commercial-indexes` en ese ambiente. Revisar duplicados de UID, folio y vínculo de oportunidad, y las cotizaciones que ya tengan un vínculo roto. Aplicar con `npm run migrate:commercial-indexes -- --apply` después de la revisión y repetir el comando para verificar que los índices se conservan. La migración de catálogo se revisa con `npm run migrate:catalog-indexes`.
5. Activar backend, panel y sitio en la misma ventana. El panel necesita los endpoints de bandeja, archivo y revisiones. La edición de cotizaciones de la nueva API exige `expectedVersion`. El sitio envía la nueva forma del payload después de activar el backend. En preproducción verificar recepción y reintento, toma de una solicitud por Ventas, emisión y revisión, archivo y recuperación, historial de cliente y ficha de catálogo.

Si falla el backend, retirar tráfico y restaurar la revisión compatible del panel y sitio en la misma ventana. Conservar los datos, las revisiones emitidas y la cola. Una revisión antigua del backend que permite editar cotizaciones emitidas o borrar oportunidades debe quedar fuera de operación comercial. Usar el respaldo para recuperación de datos después de comprobar el alcance y el punto de corte.

## Activar Brevo

Configurar `BREVO_API_KEY` como secreto del backend. Por defecto, los avisos comerciales van a `ventas@zivena.mx` y el remitente es `Zivena <ventas@zivena.mx>`. Confirmar que esa dirección está habilitada como remitente en la cuenta de Brevo. Si la cuenta usa otra dirección, configurar `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME` o `COMMERCIAL_ALERTS_EMAIL`.

El sitio entrega el folio al guardar la solicitud y la cola. El backend prepara un aviso para Ventas y un acuse para el cliente cuando la solicitud incluye un correo y consentimiento. La cola guarda una clave de deduplicación por mensaje y registra si Brevo lo aceptó. La entrega al buzón se confirma con el registro de eventos transaccionales de Brevo. [API de Brevo](https://developers.brevo.com/reference/send-transac-email)

El servicio procesa la cola al aceptar solicitudes nuevas y cada 30 segundos mientras una instancia esté activa. En Cloud Run, programar un job con el mismo secreto y acceso a la base para que también avance cuando el servicio esté en reposo. El comando del contenedor es `node dist/scripts/checkCommercialOperations.js --reconcile --send`. Ejecutar uno por vez y configurar un intervalo compatible con la caducidad de la clave de deduplicación. Los fallos antiguos o ambiguos se marcan para revisión y se contrastan con los registros de Brevo antes de reenviar. [Deduplicación de Brevo](https://developers.brevo.com/docs/heterogenous-versions-batch-emails)

## Seguimiento

- `npm run ops:commercial` consulta solicitudes por reconciliar, antigüedad de la bandeja, avisos pendientes o fallidos, horas hasta el primer registro de la etapa Contactados y revisiones emitidas y aprobadas en 30 días. Los datos de actividad se acumulan a partir de esta versión.
- `npm run ops:commercial -- --reconcile` reconstruye el vínculo o la cola de solicitudes web versionadas incompletas usando lo guardado en el lead. Revisar por separado los vínculos históricos identificados en el preflight.
- Usar los códigos HTTP y duración del log del servicio para seguimiento de errores y p95. Configurar avisos operativos sobre los eventos `lead_notification_failed`, `lead_notification_worker_failed` y `website_request_reconciliation_failed`, y sobre el retraso de la bandeja.
- Las fichas nuevas aparecen por slug en cuanto el producto queda visible. Reconstruir y publicar el sitio para actualizar el HTML estático y el sitemap. El build de CI usa un catálogo de prueba y comprueba paginación, URLs, redirecciones y metadatos.
