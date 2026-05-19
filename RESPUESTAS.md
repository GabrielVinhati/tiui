# RESPUESTAS

## 1. Problemas encontrados

### Problema 1: las órdenes canceladas se podían marcar como pagadas
En `orders.service.ts` la validación solo rechazaba el estado `paid`. Cualquier otro estado pasaba, incluido `cancelled`. Lo reproduje con un PATCH a ORD-1004 y la orden quedaba con `paid_amount` mayor a cero. El webhook de PayCash tenía exactamente el mismo problema.

Es un bug que toca plata directo, así que lo puse arriba en la lista. Lo resolví definiendo una lista explícita de estados pagables (pending, in_route, delivered) y devolviendo 409 con el motivo cuando no aplica. Para mantenerlo prolijo desde la ruta usé un error tipado, `OrderNotPayableError`, en lugar de tirar un Error genérico.

### Problema 2: webhooks procesados más de una vez
El handler insertaba el log y aplicaba el pago sin verificar si el `provider_event_id` ya había sido procesado. El propio seed tenía dos filas con el mismo evento, así que el patrón ya quedaba sugerido. Lo reproduje haciendo dos POST con el mismo `eventId` y el `paid_amount` se duplicaba.

Le puse idempotencia en dos lados: un índice único en `payment_webhook_logs(provider, provider_event_id)` y un chequeo previo en la app que devuelve `applied:false, reason:'duplicate'`. También capturo el error de unique violation dentro de la transacción por si dos requests llegan a la vez y los dos pasan el chequeo previo.

### Problema 3: el reporte diario no cuadraba
El SQL incluía órdenes canceladas en la suma y filtraba por `created_at` en vez de por la fecha del cobro. Acá tomé una decisión más estructural en vez de parchar el query: agregué una tabla `payments` que registra cada movimiento (manual o webhook) con su `paid_at`. El reporte ahora suma desde ahí. Lo cancelled queda fuera por construcción y la fecha refleja el cobro real, no la creación de la orden.

### Problema 4: `recipient_name` NULL rompía la consulta
El mapper hacía `row.recipient_name.trim()` sin chequear null y reventaba con ORD-1005. Lo arreglé respetando el null en el mapeo.

### Problema 5: el filtro de status se ignoraba al combinar con `from` o `to`
La condición tenía un `&& !filters.from && !filters.to` que apagaba el filtro de status apenas había rango de fechas. Saqué la negación y ahora cada filtro se compone por separado.

### Auditoría
Solo se insertaba en `audit_logs` cuando la orden pasaba a paid. El README pedía cualquier transición relevante. La centralicé en un helper, `recordStatusChange`, que solo inserta si el status efectivamente cambió y se llama desde el mismo punto donde se actualiza la orden, dentro de la misma transacción.

## 2. Cambios realizados

Mantuve el patrón del repo: rutas que validan con Zod, services que orquestan y repositorios que hacen el SQL. No reescribí nada de la estructura.

En las migraciones agregué la tabla `payments` y el índice único en `payment_webhook_logs`. En el seed saqué el evento duplicado, que ahora chocaba con la unique, y agregué filas en `payments` para que el reporte diario fuera testeable de forma determinista.

En los services envolví las operaciones que tocan más de una tabla en una transacción explícita y agregué `SELECT FOR UPDATE` al cargar la orden, para evitar carrera entre un pago manual y un webhook simultáneos sobre la misma orden. Saqué las queries de la tabla `payments` a un repositorio chico nuevo (`payments.repository.ts`) para no engordar el service. La auditoría quedó como helper que acepta el cliente de transacción, así corre dentro del mismo BEGIN/COMMIT.

## 3. Pruebas

Implementé los `it.todo` que venían en el repo y sumé casos extra para no quedarme solo en el camino feliz. Cubrí pagos a órdenes canceladas y ya pagadas con 409 y motivo, pagos con monto negativo, con body inválido o con id no numérico, webhooks duplicados, webhooks a órdenes no pagables, payloads incompletos y validaciones de fecha en el reporte. También verifico que cuando una orden transita a paid quedan filas en `payments` y en `audit_logs`, y que un pago parcial no infla la auditoría.

En total quedaron 36 tests entre las tres suites, corriendo en menos de dos segundos.

## 4. Riesgos pendientes

El principal es concurrencia más allá de una sola instancia. Hoy mitigo el caso de dos pagos simultáneos sobre la misma orden con `SELECT FOR UPDATE` dentro de la transacción y la unique constraint del webhook, pero no llegué a hacer un test de carga formal ni probarlo con varias réplicas de la API.

El otro tema es que el endpoint del webhook no valida origen. Cualquier request bien formado se procesa.

## 5. Qué haría diferente en producción

Lo primero sería poner una firma en el webhook (HMAC con un secreto compartido) para no depender de que nadie más conozca la URL. Después agregaría logs estructurados y un par de métricas, como mínimo cuántos duplicados se rechazan por día, para tener visibilidad si algo se descontrola en el proveedor. Si el volumen creciera bastante, miraría particionar `payments` por mes, pero para este alcance no lo veo necesario.

## 6. Uso de IA

Sí, la usé. La usé para tres cosas concretas: dividir el problema en tareas más chicas para no perder foco con el tiempo limitado, repasar casos de prueba que se me podían escapar (recipient_name nulo, transiciones que no cambian de estado, validaciones de input), y discutir si tal o cual responsabilidad quedaba mejor en el service o en el repositorio.

La priorización por impacto operativo, la decisión de armar la tabla `payments` como ledger, meter `SELECT FOR UPDATE` y el modelado del error tipado las cerré yo. Cada sugerencia la validé corriendo los tests y leyendo el código completo, y descarté lo que no se justificaba en este alcance.
