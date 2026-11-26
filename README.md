# MDFX Editor (versión HTML)

Editor visual para diseñar overlays de **Markdown animado** en OBS Studio: capas de texto que se
arrastran sobre un lienzo transparente, con títulos que ondulan, cambian de color o brillan. El
resultado se dibuja en una fuente **Markdown** del plugin de Exeldro.

Es la primera versión del proyecto MDFX: la versión HTML, que usa el plugin
[obs-markdown](https://github.com/exeldro/obs-markdown) de Exeldro para mostrar el resultado. La
versión definitiva será un plugin nativo, sin navegador.

## Requisitos

- OBS Studio 30 o más nuevo, con el servidor WebSocket activo (**Herramientas → Configuración del servidor WebSocket**).
- El plugin [Markdown Source](https://obsproject.com/forum/resources/markdown-source.1764/) de Exeldro.

## Instalación

1. Clona o descarga este repo.
2. En OBS: **Docks → Docks de navegador personalizados**. Nombre `MDFX` y URL
   `file:///C:/ruta/a/obs-markdown-fx/index.html`.
3. En el dock presiona **⚙**, escribe la contraseña del WebSocket si tiene, y **Conectar**.
   Con *Recordar en este equipo* queda guardada en el almacenamiento local del dock.

El dock es angosto por defecto; despégalo y agrándalo para trabajar cómodo. En un dock estrecho
los paneles se apilan debajo del lienzo.

También funciona en cualquier navegador abriendo `index.html`. Sin conexión trabaja como
borrador local.

## Uso

1. Elige una fuente Markdown en la lista, o **+ Fuente** para crear una en la escena actual con
   el tamaño del lienzo de OBS.
2. Agrega capas (**Título**, **Texto**, **Tabla**) o una **plantilla**: título animado, tercio
   inferior, tabla de estado.
3. Arrastra y redimensiona en el lienzo. Se ajusta a orillas y centros; **Alt** desactiva el
   ajuste. Doble clic en una capa abre su Markdown.
4. En el panel derecho: posición, tamaño, fuente, color, alineación y los **efectos de cada título**.
5. **Aplicar** (o **Ctrl+Enter**) manda el diseño a la fuente. Con **En vivo**, cada cambio se
   aplica solo.

**Descartar** regresa a lo que tiene OBS. Si la fuente cambia fuera del editor mientras tienes
cambios sin aplicar, el editor te pregunta qué conservar; nunca sobrescribe sin avisar. Los
cambios sin aplicar se guardan como borrador y se ofrecen al volver a abrir el dock.

| Atajo | Acción |
|---|---|
| Ctrl+Z / Ctrl+Y | Deshacer / rehacer (un arrastre o un slider cuenta como un solo paso) |
| Ctrl+D | Duplicar |
| Supr | Borrar |
| Flechas (Shift = 10 px) | Mover la selección |
| Ctrl/Shift + clic | Selección múltiple |
| Esc | Quitar la selección |

## Efectos

Los efectos van en los títulos de Markdown, con una anotación al final:

```markdown
# Bienvenidos al directo {fx=wavy+rainbow+glow amplitude=12 speed=0.5 glow=0.3}
```

El inspector escribe esa anotación por ti y no toca el resto del Markdown.

| Efecto | Qué hace | Parámetros |
|---|---|---|
| `wavy` (Ola) | Cada letra sube y baja en una onda seno | `amplitude` 0–64 px (8), `frequency` 0–4 ondas por ancho (2), `speed` 0–10 ciclos/s (0.33), `phase` 0–1 (0) |
| `rainbow` (Arcoíris) | Degradado continuo que recorre el título, también dentro de cada letra | `speed` |
| `aurora` | Igual con verdes, azules y rosas | `speed` |
| `pulse` (Pulso) | Late suavemente | `speed` |
| `glow` (Brillo) | Resplandor que sigue a las letras aunque se muevan | `glow` 0–1 (0.25) |

Orden de la cadena: ola → color → pulso → brillo. Un efecto desconocido, fuera de orden o con un
valor fuera de rango se ignora o usa su valor por defecto, y el editor lo avisa.
`speed=0` congela la animación.

## Cómo funciona

- El editor convierte el Markdown a HTML con su propio parser (`md.js`) y le manda a la fuente
  el HTML ya armado; el plugin de Exeldro lo deja pasar tal cual. Así la vista previa y OBS usan
  el mismo HTML, el mismo CSS y el mismo Chromium, y se ven igual.
- El plugin solo deja inyectar CSS, no JavaScript. Por eso el editor mide la posición de cada
  letra en su vista previa y la deja escrita en el HTML como variables CSS; en OBS solo corren
  animaciones CSS. La ola usa 24 tramos de seno: el error es menor a 0.1 px con 8 px de amplitud.
- El diseño completo (capas, posiciones, estilos, Markdown) se guarda como JSON dentro de la
  configuración de la propia fuente (`mdfx_composition`), así que viaja con la colección de
  escenas. Una fuente Markdown que nunca se editó con MDFX se abre como una sola capa con su texto.
- Los enlaces se muestran como texto y el HTML escrito en el Markdown se muestra literal: nunca
  se ejecuta.

| Archivo | Qué hace |
|---|---|
| `index.html` | Interfaz y estilos del editor |
| `editor.js` | Lienzo, capas, inspector, historial y conexión con OBS |
| `compose.js` | Modelo de la composición, validación, dibujo y salida para OBS |
| `md.js` | Markdown → HTML, anotaciones `{fx=...}` |
| `fx.js` | Registro de efectos, validación y animaciones CSS |
| `obsws.js` | Cliente mínimo de obs-websocket 5 |

## Límites conocidos

- Cada fuente Markdown es un navegador (CEF) dentro de OBS: usa más memoria que una fuente de
  texto. La versión nativa quitará esa dependencia.
- La vista previa reinicia las animaciones al editar; en OBS arrancan cuando se aplica.
- La ola separa cada letra, así que las ligaduras de la fuente (fi, fl) se dibujan separadas.
- Fuentes: el campo sugiere las de Windows más comunes y unas 50 de Google Fonts (marcadas así en la lista);
  puedes escribir el nombre de cualquier fuente instalada. Las de Google Fonts se descargan solas, solo las
  que usa alguna capa, así que OBS necesita internet para mostrarlas; sin red usa la fuente de respaldo.

## Licencia

MIT
