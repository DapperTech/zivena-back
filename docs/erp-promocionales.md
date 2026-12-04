# ERP de Zivena

Esta rama se usa en conjunto con `DapperTech/zivena-panel` en `zivena-erp`. El sitio de catálogo sigue usando su API v2. La nueva operación interna usa API v1 y los perfiles del panel. El único acceso del cliente es el enlace temporal a los artes de su pedido.

## Flujo de trabajo

1. En Comercial, registra el cliente o toma su solicitud web. Programa un seguimiento desde la ficha. La bandeja muestra responsable, vencimiento, actividades completadas y motivos de reprogramación.
2. Genera y aprueba la cotización. En **Pedidos y compras → Cotizaciones aprobadas** confirma el pedido y su fecha compromiso. El pedido conserva la revisión aprobada, incluso al abrir un borrador posterior. Una misma cotización produce un solo pedido.
3. Surte las partidas con órdenes de compra y recepciones parciales o reserva mercancía libre con el mismo SKU y variante desde **Almacén**. La reserva mueve piezas de libres a comprometidas. Las salidas de un pedido ocurren al enviar. Conservar el motivo de cada ajuste físico permite reconstruir el movimiento.
4. En **Logos y mockups**, crea el enlace del cliente. Puede subir PNG, JPG o PDF (5 MB por archivo). Usa un logo raster para componer una propuesta sobre la foto del artículo, o carga un mockup terminado. El cliente puede pedir cambios o aprobar la versión vigente. La aprobación se registra en el portal por partida y versión, con el nombre declarado del cliente. El personal puede solicitar correcciones. Un nuevo mockup reabre la revisión de su partida y un logo nuevo requiere actualizar los mockups de las partidas personalizadas. Los enlaces duran siete días y se pueden revocar. Un pedido antiguo que ya esté en producción con arte pendiente permite completar su revisión antes de liberarlo.
5. Al emitir una cotización web, revisa la personalización de cada partida. En borrador puede quedar por definir. Producción requiere abastecimiento completo y la aprobación del cliente para el mockup vigente de cada partida personalizada. Registra la inspección, impresión y color por partida. Una inspección fallida conserva el pedido en producción. Para enviar, registra transportista, guía y destino. Para entregar, registra quién recibió. Las incidencias posteriores conservan su resolución. Los ajustes de mercancía y dinero se registran explícitamente.
6. En **Finanzas**, registra anticipos, documentos de venta, compras recibidas y gastos. Una factura administrativa por pedido copia los conceptos y aplica los anticipos. Se pueden reunir compras recibidas del mismo pedido, proveedor y moneda en un solo documento. Relaciona el UUID del CFDI emitido externamente e imprime el documento administrativo. Los pagos parciales y reversos conservan fecha, autor y referencia.
7. En **Reportes → Estados financieros**, consulta resultados del período, flujo con saldo inicial y final, balance y antigüedad de cartera al corte. Cada moneda tiene su propio libro. El valor de inventario y el costo se basan en compras contabilizadas, saldos iniciales y costo capturado al facturar o registrar una salida contable. Revisa los ajustes físicos contra el libro antes de cerrar un período.

## Decisiones de adaptación

Se revisó el código de Dapper ERP en `236942d0`. La orquestación comercial de `sales-operations-orchestrator.service.ts` inspiró la conversión de cotización a pedido. El modelo de cartera de `receivable-portfolio.read-model.ts` y el puerto de timbrado de `invoice-stamping.port.ts` orientaron la distinción entre venta, cobro y comprobante fiscal. El ciclo de diseño de `pm-design-lifecycle.ts` se adaptó a aprobaciones por versión y artículo. Los centros de control y los seguimientos con responsable se conservaron como patrones de operación. Zivena usa sus propios datos, modelos, permisos y componentes Angular.

El ERP cubre una empresa y un almacén lógico. Hosting, igualas de servicios, control de horas y consolidación interempresa de Dapper quedaron fuera. Para otra iteración se identificaron timbrado y cancelación mediante PAC, notas de crédito y devoluciones valorizadas, conciliación bancaria, costeo automático de existencias, entregas parciales y operación multi-almacén. La configuración de Brevo existente sigue siendo independiente de los seguimientos y del portal de artes.

## Verificación local

Usa Node 24, MongoDB con réplica y Firebase Auth Emulator. Los nuevos módulos usan transacciones para archivos con sus metadatos, reservas y contabilización de anticipos. Los comandos siguientes se ejecutan en el backend.

```powershell
npm ci
firebase emulators:start --only auth --project demo-zivena-erp --config firebase.emulators.json
```

Con el emulador activo, abre otra terminal. El smoke espera un replica set local accesible por loopback. Genera y limpia su propia base y perfiles de prueba. El resto de las suites usa las variables indicadas para habilitar sus pruebas de integración.

```powershell
$env:ERP_SMOKE_MONGO_URI = 'mongodb://127.0.0.1:47119/?replicaSet=rsZivena'
$env:ERP_OPERATIONS_TEST_URI = $env:ERP_SMOKE_MONGO_URI
$env:ERP_WAREHOUSE_TEST_URI = $env:ERP_SMOKE_MONGO_URI
$env:ZIVENA_FOLLOW_UP_TEST_MONGO_URI = $env:ERP_SMOKE_MONGO_URI
$env:FINANCE_TEST_MONGO_PORT = '47119'
npm test
npm run smoke:erp
```

Para usar el panel conectado al emulador, ejecuta la API con `AUTH_BYPASS=false`, `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099`, `FIREBASE_PROJECT_ID=demo-zivena-erp`, una base de pruebas y un perfil activo en `users` con el UID del emulador. En el panel usa `npm ci` y `npm run start:emulator`. El build habitual conserva la configuración de Firebase del proyecto. El portal debe servirse en el mismo origen que su API o mediante un proxy para `/api`; las rutas del panel y `/entrega-arte/:id` requieren el fallback de la SPA.

## Preparación para integrar las dos ramas

En una restauración de pruebas, apunta `MONGO_URI` y `MONGO_DB_NAME` a la base correcta. Los comandos de migración sin opción muestran el diagnóstico. El índice único parcial de UUID fiscal evita vincular un CFDI a dos registros. El migrador detiene la aplicación si detecta duplicados.

```powershell
npm run migrate:commercial-indexes
npm run migrate:erp-indexes
npm run migrate:commercial-indexes -- --apply
npm run migrate:erp-indexes -- --apply
npm run adopt:erp-suppliers
```

Para incorporar proveedores del directorio anterior, revisa el diagnóstico y usa `npm run adopt:erp-suppliers -- --apply`. Puedes limitarlo a un proveedor con `--id=<ObjectId>`. Conserva el identificador original y las correcciones registradas en el ERP. Examina los homónimos por separado. Los pedidos históricos conservan su esquema anterior. Una cotización vinculada a un pedido histórico activo queda bloqueada para una nueva conversión.
