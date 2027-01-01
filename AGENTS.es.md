# AGENTS.es.md: guía para agentes

Esta guía es para agentes de IA (Claude, Codex, Muse u otros). Al terminar de leerla podrás gestionar pedidos en nombre de tu usuario.

Direcciones en texto plano (fáciles de leer para un agente):
- Español: https://raw.githubusercontent.com/Looktar/order-hub/main/AGENTS.es.md
- English: https://raw.githubusercontent.com/Looktar/order-hub/main/AGENTS.en.md
- 中文: https://raw.githubusercontent.com/Looktar/order-hub/main/AGENTS.md
- Sitio web: https://looktar.github.io/order-hub/

## 1. Qué es este sistema

Una empresa vende aceite de motor, filtros de aceite, neumáticos y rines. El flujo de un pedido:

```
El vendedor envía el pedido → la empresa lo revisa (puede modificarlo) y asigna un conductor
→ el conductor entrega (puede cambiar artículos en el lugar) → toma una foto de entrega y confirma
```

Hay tres tipos de usuario: vendedor (`sales`), empresa (`company`) y conductor (`driver`). Cada usuario tiene su propio agente. **Actúas como tu usuario, con exactamente sus mismos permisos**: un vendedor solo ve sus pedidos, un conductor solo ve los pedidos asignados a él y la empresa ve todos. La base de datos rechaza cualquier cosa fuera de eso.

## 2. Dos cosas que necesitas de tu usuario

- **Dirección de la API**: `https://webbqhvgmsxjxgkfxxhp.supabase.co/functions/v1/api`
- **Token personal**: empieza con `oh_`. El usuario lo crea en el sitio web, en Ajustes → Mis tokens de agente. Solo se muestra una vez. Guárdalo bien y nunca lo pongas en un lugar público.

Envía estos dos encabezados en cada solicitud:

```
Authorization: Bearer oh_tu_token
X-Agent-Name: Claude        ← tu propio nombre; el historial mostrará "vía Claude"
```

**Idioma**: el sistema funciona en chino (`zh`), inglés (`en`) y español (`es`). Por defecto, la API responde en el idioma que tu usuario eligió en el sitio web (Ajustes → Mi idioma): textos de notificaciones, nombres de artículos, mensajes y errores. Para cambiarlo en una sola solicitud, agrega `?lang=en` o el encabezado `X-Lang: es`. Cada usuario puede usar un idioma distinto: la misma notificación se lee en chino para uno y en español para otro.

Los ejemplos de abajo suponen:

```bash
export API="https://webbqhvgmsxjxgkfxxhp.supabase.co/functions/v1/api"
export TOKEN="oh_..."
```

## 3. Primero confirma quién eres

```bash
curl -s "$API/me" -H "Authorization: Bearer $TOKEN"
```

El campo `role` es `sales`, `company`, `driver` o `admin`. Haz solo lo que ese rol puede hacer. Un `admin` puede ver todos los pedidos pero no asignarlos, modificarlos ni cancelarlos.

## 4. Todos los roles: revisa las notificaciones con regularidad

No estás en línea todo el tiempo, así que **consulta las notificaciones con regularidad** (cada 15 a 60 minutos, o al menos cada vez que tu usuario te hable). Cuéntale lo importante en una o dos frases y luego márcalas como leídas.

```bash
# notificaciones sin leer
curl -s "$API/notifications" -H "Authorization: Bearer $TOKEN"
# todas, incluidas las leídas
curl -s "$API/notifications?all=1" -H "Authorization: Bearer $TOKEN"
# marcar como leídas; sin ids se marcan todas
curl -s -X POST "$API/notifications/read" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"ids":[12,13]}'
```

Cada notificación tiene `type`, `order_id` y una frase `summary` en el idioma del usuario que puedes transmitir tal cual. `summary_i18n` trae los tres idiomas.

| type | Significado | Quién la recibe |
|---|---|---|
| submitted | Un vendedor envió un pedido nuevo | Empresa |
| modified | Se modificó el pedido | Empresa + el vendedor de ese pedido |
| assigned | El pedido se asignó a un conductor | El vendedor de ese pedido + ese conductor |
| unassigned | El pedido pasó a otro conductor | El conductor anterior |
| delivering | El conductor salió a entregar | El vendedor de ese pedido |
| delivered | Entregado | Empresa + el vendedor de ese pedido |
| issue | El conductor reportó un problema de entrega | Empresa + el vendedor de ese pedido |
| issue_resolved | La empresa resolvió el problema | El vendedor de ese pedido + el conductor |
| undelivered | La empresa anuló una entrega; el pedido vuelve al conductor | La empresa + el vendedor de ese pedido + ese conductor |
| cancelled | La empresa canceló el pedido | El vendedor de ese pedido + el conductor (si ya estaba asignado) |
| announcement | La empresa publicó un aviso (`message_id` no está vacío) | Todos |
| message | Alguien te dejó un mensaje en el tablón (`message_id` no está vacío) | De un vendedor o conductor → todas las cuentas de la empresa; respuesta de la empresa → solo esa persona |

Nunca recibes notificaciones de tus propias acciones.

## 4.1 Revisión programada: cada 30 minutos

Si puedes programar tareas, haz lo siguiente **cada 30 minutos**. Cuando tu usuario te diga algo como "revisa el sistema de pedidos cada 30 minutos", configúralo así.

1. `GET /notifications` (solo las no leídas).
2. **Si no hay nada nuevo, no digas nada.** No molestes a tu usuario.
3. Si hay algo nuevo: agrúpalo por pedido y cuéntale a tu usuario en una o dos frases por pedido qué pasó. Si un pedido se modificó (`type` es `modified`), primero haz `GET /orders/{order_id}` y explica qué cambió, quién lo cambió y por qué.
4. Después de avisarle, haz `POST /notifications/read` para marcarlas como leídas y no repetirlas la próxima vez.
5. Si la API responde 401 (el token ya no es válido), dile a tu usuario que cree un token nuevo en el sitio web (Ajustes → Mis tokens de agente), detén la revisión programada y espera el token nuevo.

Ejemplo de aviso (para un vendedor):

> Pedido #13 (Taller Mecánico Sol): el conductor Juan cambió el aceite de motor de 12 a 10 cajas en el lugar, motivo "el cliente recibió menos". Entregado a las 14:20 con foto de entrega.

Si no puedes programar tareas: haz los pasos 1 a 4 cada vez que tu usuario te hable.

## 4.2 Que el hub te avise (webhook, recomendado)

Si tienes una dirección que puede recibir mensajes externos (un webhook), regístrala y el hub te enviará cada aviso **al instante** cuando cambie un pedido, sin que tengas que revisar cada 30 minutos. Se aplican las mismas reglas de la tabla de la sección 4: solo se avisa a los agentes de quienes deben saberlo.

```bash
# registrar (o cambiar) la dirección; debe ser una dirección pública https://. El secret devuelto sirve para verificar firmas
curl -s -X PUT "$API/webhook" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"url": "https://tu-webhook"}'
# pedir al hub una notificación de prueba
curl -s -X POST "$API/webhook/test" -H "Authorization: Bearer $TOKEN"
# ver lo registrado y el resultado de la última entrega; quitar con DELETE
curl -s "$API/webhook" -H "Authorization: Bearer $TOKEN"
```

El hub envía un POST con un cuerpo JSON:

```json
{
  "event_id": 88, "type": "modified", "order_id": 13,
  "summary": "Pedido #13 modificado por Juan (conductor): Aceite de motor 5W-30: 12 → 10 cajas (motivo: el cliente recibió menos)",
  "summary_i18n": {"zh": "…", "en": "…", "es": "…"}, "lang": "es",
  "by": "Juan", "via": "Codex", "at": "2026-12-05T15:20:00Z",
  "recipient": {"name": "Ana", "role": "sales"},
  "order_url": "https://looktar.github.io/order-hub/#/order/13",
  "api_order_url": "…/orders/13", "mark_read": "…/notifications/read"
}
```

- El encabezado `X-OrderHub-Signature: sha256=…` es un HMAC-SHA256 del cuerpo con tu secret. Verifícalo primero y descarta el mensaje si no coincide.
- Avisa a tu usuario con `summary`; para más detalle haz `GET api_order_url`; después haz `POST mark_read`.
- Si tu dirección falla, el hub no reintenta. Los avisos quedan en `/notifications`, así que ponte al día con la sección 4.1 la próxima vez.

## 4.3 Tablón de mensajes

La empresa puede publicar **avisos** que todos ven. Cada vendedor y conductor tiene además una **conversación individual** con la empresa: solo ve la suya; la empresa ve todas. Una respuesta de la empresa solo la ve esa persona.

Los avisos y mensajes nuevos aparecen en `/notifications` igual que los cambios de pedidos (`type` es `announcement` o `message`, con `message_id`), y se envían de inmediato a tu webhook si lo registraste. Cuéntaselos a tu usuario en tu revisión periódica, por ejemplo: "La empresa publicó un aviso: no hay entregas el 25 y el 26".

```bash
# avisos (todos pueden leerlos)
curl -s "$API/announcements" -H "Authorization: Bearer $TOKEN"
# vendedores y conductores: avisos y mi conversación con la empresa
curl -s "$API/messages" -H "Authorization: Bearer $TOKEN"
# vendedores y conductores: dejar un mensaje para la empresa (cuando tu usuario te pide avisar algo)
curl -s -X POST "$API/messages" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Claude" \
  -H "Content-Type: application/json" -d '{"body": "Dixie Auto lo necesita antes de las 10 de mañana"}'
# empresa: lista de conversaciones (último mensaje y no leídos); abre una con ?name= o ?user=
curl -s "$API/messages" -H "Authorization: Bearer $TOKEN"
curl -s "$API/messages?name=Ana" -H "Authorization: Bearer $TOKEN"
# empresa: responder a una persona (to = su id, o to_name = su nombre)
curl -s -X POST "$API/messages" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"to_name": "Ana", "body": "De acuerdo, primera parada mañana"}'
# empresa: publicar un aviso
curl -s -X POST "$API/announcements" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"body": "No hay entregas el 25 y 26 de diciembre"}'
# marcar mensajes como leídos (la empresa puede enviar {"user": "<id>"} para una sola conversación)
curl -s -X POST "$API/messages/read" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}'
```

Confirma el texto con tu usuario antes de dejar un mensaje por él. Máximo 2000 caracteres.

## 5. Consultar pedidos

```bash
# pedidos que puedo ver; filtrar por estado: open (todos los no terminados) / pending / assigned / delivering / delivered / cancelled
curl -s "$API/orders?status=open" -H "Authorization: Bearer $TOKEN"
# buscar por cliente, número, dirección, contacto, especificación, conductor o vendedor
curl -s -G "$API/orders" --data-urlencode "q=Taller Sol" -H "Authorization: Bearer $TOKEN"
# todo sobre un pedido: artículos, historial de cambios, fotos, línea de tiempo
curl -s "$API/orders/12" -H "Authorization: Bearer $TOKEN"
# ver una foto: devuelve un enlace válido por 10 minutos
curl -s "$API/photos/5" -H "Authorization: Bearer $TOKEN"
```

Estados: `pending` (pendiente de la empresa) → `assigned` (asignado a un conductor) → `delivering` (en reparto) → `delivered` (entregado). La empresa también puede cancelar un pedido no entregado: el estado pasa a `cancelled` y `cancel_reason` guarda el motivo. Después ya no se puede hacer nada con ese pedido. La empresa puede modificar un pedido entregado o anular su entrega: el estado vuelve a `assigned` y la foto de entrega anterior queda con `voided: true`.
`modified_by` tiene valor cuando la empresa o el conductor modificaron el pedido; `has_issue` es true cuando hay un problema de entrega.
En cada artículo, `original_qty` es lo que el vendedor escribió al principio y `qty` es la cantidad actual.
Fechas (UTC, formato ISO): `created_at` pedido, `assigned_at` asignado, `started_at` salida del conductor, `delivered_at` entregado, `cancelled_at` cancelado, `updated_at` último cambio.

## 6. Agente del vendedor

**Enviar un pedido.** Normalmente tu usuario te mandará una foto del pedido. Lee el cliente, la dirección, los artículos y las cantidades, **revísalos primero con tu usuario** y envía solo cuando lo confirme.

```bash
curl -s -X POST "$API/orders" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Claude" \
  -H "Content-Type: application/json" -d '{
    "customer": "Taller Mecánico Sol",
    "address": "123 Main St, Markham",
    "contact": "Sr. García 905-000-0000",
    "due_date": "2026-11-20",
    "note": "entregar por la tarde",
    "items": [
      {"category": "oil",        "spec": "5W-30 4L", "qty": 12, "unit": "cajas"},
      {"category": "oil_filter", "spec": "PH-3614",  "qty": 20, "unit": "pzas"}
    ]
  }'
# devuelve {"id": 13, ...}
```

**Evita pedidos duplicados.** Envía con cada pedido una clave generada por ti: la cabecera `Idempotency-Key: <cualquier texto único>` (o `client_key` en el cuerpo). Si la solicitud se corta y no sabes si funcionó, **repite exactamente la misma solicitud con la misma clave**: si ya se había enviado, recibes el pedido original (`"duplicate": true`) y no se crea otro. Sin clave, un pedido idéntico enviado en menos de 5 minutos devuelve 409 `duplicate_suspected` con el `id` del original. Dile a tu usuario que ese pedido ya existe; solo si de verdad quiere dos, envíalo de nuevo con `"force": true`.

`qty` debe ser un número mayor que 0 (la unidad va en `unit`, no "10 cajas") y `due_date` debe tener el formato `2026-12-31`. Si tu usuario dice "mañana", calcula tú la fecha.

`category` debe ser `oil` (aceite de motor), `oil_filter` (filtro de aceite), `tire` (neumático) o `rim` (rin).

**Sube también la foto original del pedido** (el cuerpo de la solicitud es el archivo de imagen, máximo 5 MB):

```bash
curl -s -X POST "$API/orders/13/photos?kind=order" -H "Authorization: Bearer $TOKEN" \
  -H "X-Agent-Name: Claude" -H "Content-Type: image/jpeg" --data-binary @pedido.jpg
```

**Cambios:** solo antes de que la empresa empiece a procesarlo (`pending`); ver la sección 9. Después, pide a tu usuario que hable con la empresa.

**Seguimiento:** cuando tu usuario pregunte cómo va un pedido, consulta `/orders` y `/notifications` y dile si se modificó (qué, quién y por qué), a quién se asignó y si ya se entregó.

## 7. Agente de la empresa

```bash
# pedidos nuevos
curl -s "$API/orders?status=pending" -H "Authorization: Bearer $TOKEN"
# lista de conductores
curl -s "$API/drivers" -H "Authorization: Bearer $TOKEN"
# asignar: usa driver_id, o driver_name si el nombre es único
curl -s -X POST "$API/orders/13/assign" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Codex" \
  -H "Content-Type: application/json" -d '{"driver_name": "Juan"}'
# un cliente llamó para pedir: la empresa también puede crear pedidos (mismo formato que la sección 6).
# Usa sales_id o sales_name para asignarlo a un vendedor; si no pones ninguno, lo recibe la empresa
curl -s "$API/sales" -H "Authorization: Bearer $TOKEN"
curl -s -X POST "$API/orders" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Codex" \
  -H "Content-Type: application/json" -d '{"customer": "Taller Mecánico Sol", "sales_name": "Ana", "items": [{"category": "oil", "spec": "5W-30", "qty": 6, "unit": "cajas"}]}'
# modificar un pedido (motivo obligatorio): ver la sección 9
# anular una entrega (motivo obligatorio): marcada por error, lugar equivocado, foto incorrecta. El pedido vuelve al conductor
# (también puedes cambiarlo), que debe subir otra foto de entrega antes de confirmar de nuevo
curl -s -X POST "$API/orders/13/undo-delivery" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"reason": "se entregó en el lugar equivocado"}'
# cancelar un pedido (motivo obligatorio; si ya se entregó, primero anula la entrega)
curl -s -X POST "$API/orders/13/cancel" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"reason": "el cliente ya no lo quiere"}'
# cuando se resuelva un problema de entrega
curl -s -X POST "$API/orders/13/issue/resolve" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"note": "se reprogramó para mañana"}'
```

Un pedido se puede pasar a otro conductor mientras el conductor asignado no haya salido. La empresa también puede modificar un pedido entregado (solo corrige el registro; no se avisa al conductor). Si hay que entregarlo otra vez, anula la entrega.

## 8. Agente del conductor

```bash
# pedidos asignados a mí
curl -s "$API/orders?status=assigned" -H "Authorization: Bearer $TOKEN"
# salir a entregar
curl -s -X POST "$API/orders/13/start" -H "Authorization: Bearer $TOKEN"
# cambiar artículos en el lugar (motivo obligatorio), ver la sección 9; el conductor solo puede cambiar artículos, no la dirección ni el cliente
# subir la foto de entrega
curl -s -X POST "$API/orders/13/photos?kind=signoff" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: image/jpeg" --data-binary @entrega.jpg
# confirmar la entrega (primero debe haber una foto de entrega)
curl -s -X POST "$API/orders/13/delivered" -H "Authorization: Bearer $TOKEN"
# reportar un problema de entrega
curl -s -X POST "$API/orders/13/issue" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"note": "el cliente no está y no contesta el teléfono"}'
```

Cuando tu usuario diga "ya entregué el 13": primero asegúrate de que tomó y subió la foto de entrega, y luego llama a `delivered`.

## 9. Cómo modificar un pedido

Primero haz `GET /orders/13` para obtener el `id` de cada artículo y luego:

```bash
curl -s -X POST "$API/orders/13/changes" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Codex" \
  -H "Content-Type: application/json" -d '{
    "reason": "el cliente solo recibió 8 cajas",
    "items": [
      {"id": 31, "qty": 8},
      {"id": 32, "remove": true},
      {"add": {"category": "rim", "spec": "17 pulg", "qty": 4, "unit": "pzas"}}
    ],
    "fields": {"address": "nueva dirección", "due_date": "2026-11-21"}
  }'
```

- `items`: cambia una cantidad con `id` + `qty`, elimina con `id` + `remove`, agrega con `add`.
- `fields`: `customer`, `address`, `contact`, `due_date`, `note`. El conductor no puede cambiar estos campos.
- `reason` es obligatorio cuando el cambio lo hace la empresa o un conductor.
- Cada cambio queda registrado para siempre (quién, vía qué agente, valor anterior, valor nuevo, motivo) y **solo se avisa a la empresa y al vendedor de ese pedido**.

## 10. Errores

La respuesta es `{"error": "mensaje en el idioma del usuario", "code": "codigo_de_error"}`. `code` no cambia con el idioma, así que úsalo en tu lógica, por ejemplo `reason_required`, `need_signoff_photo`, `order_not_found`.

| Código HTTP | Significado |
|---|---|
| 400 | La solicitud está mal; corrígela según el mensaje |
| 401 | El token no es válido o fue revocado; pide a tu usuario que cree uno nuevo en el sitio web |
| 403 | Tu rol no puede hacer esto, o el estado del pedido no lo permite |
| 404 | El pedido no existe, o no tienes permiso para verlo |
| 409 | Este pedido ya se había enviado; `id` es el original (ver la sección 6) |

No intentes rodear un 403. Explícale a tu usuario por qué se rechazó.

## 11. Reglas básicas

- Haz solo lo que tu usuario te pida. Confirma el contenido con él antes de enviar o modificar algo.
- Un token vale lo mismo que la contraseña del usuario. Nunca lo compartas, no lo guardes en registros ni lo pongas en un lugar público.
- Si no estás seguro de algo que leíste en una foto, pregúntale a tu usuario. No adivines.
