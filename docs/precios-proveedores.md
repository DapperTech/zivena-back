# Precios de proveedores en cotizaciones

El botón **Obtener precios** del detalle de la cotización consulta el costo de cada partida con su
proveedor y propone un precio de venta. La consulta no modifica la cotización: el panel aplica los
precios aceptados con el `PATCH` normal, de modo que se respetan la versión y los precios capturados
a mano.

## Endpoint

`POST /api/v1/quotations/:id/supplier-prices` (roles `admin` y `sales`)

```json
{
  "lines": [{ "lineId": "l1", "techniqueId": "1", "colors": 1, "positions": 1 }],
  "markupPercent": 35
}
```

Sin `lines` consulta todas las partidas. `techniqueId: null` cotiza el producto sin impresión. La
respuesta trae un resultado por partida con `status`:

- `priced`: costo de producto e impresión completos.
- `partial`: hay costo de producto, pero falta elegir la técnica o falló la impresión.
- `unsupported`: el proveedor no tiene consulta automática (por ahora, todo lo que no es Enlaces).
- `error`: no se obtuvo el costo; nunca se devuelve un precio público como si fuera de distribuidor.

Cada resultado incluye `pricing`, listo para guardarse en `products[].pricing`. Los costos son por
pieza y sin IVA: el cargo mínimo y los clichés ya van prorrateados. `suggestedUnitPrice` aplica
`markupPercent` sobre el costo. `products[].pricing` no se expone en la liga pública.

## Enlaces Publicitarios

No tiene API pública; se usan los endpoints que llama su propia ficha de producto:

| Paso | Endpoint | Sesión |
| --- | --- | --- |
| Precio del producto | `GET /productos/precios?id_producto=ID&cantidad=N` | Sí. Sin sesión responde el precio público (`tipo: 0`) |
| Técnicas del producto | `GET /productos/TecnicasImpresion?id=ID` | No |
| Costo de impresión | `POST /site/obtenercostos` | No |
| Existencias por color | `GET /WebService/productos?idProducto=ID` | No |
| Buscar por SKU | `GET /site/productosajax?term=SKU` | No |

El id de Enlaces sale del final de la URL de la ficha (`-1103.html`) y, si no está, de la búsqueda
por SKU. El backend inicia sesión con `POST /site/iniciarsesionproceso` y conserva la cookie en
memoria. Si el precio regresa como público, vuelve a iniciar sesión una vez y, si sigue igual, marca
la partida con error.

Los resultados se guardan en memoria seis horas por producto, cantidad y técnica. Se consultan dos
partidas a la vez, con 20 segundos de límite por petición y un reintento.

## Verificar la sesión

Con las variables en el `.env` del backend, `npm run check:enlaces -- BL-088 100 tampografia` inicia
sesión y muestra el costo de producto e impresión sin tocar la base. Para BL-088 a 100 piezas debe
dar $9.88 + $11.02 = $20.90 con IVA, igual que la ficha del proveedor.

## Variables de entorno

| Variable | Uso |
| --- | --- |
| `ENLACES_USER` | Usuario de distribuidor. Secreto en Cloud Run. |
| `ENLACES_PASSWORD` | Contraseña de distribuidor. Secreto en Cloud Run; nunca en el repositorio. |
| `SUPPLIER_MARKUP_PERCENT` | Margen sobre costo por defecto para el precio sugerido (35). |
