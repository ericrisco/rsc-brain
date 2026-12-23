# Usar la web de rsc-brain

Una guía corta para curadores y para quien trabaja con la web en lugar de con un agente. En el menú de tu
cuenta, **Qué significa cada palabra** explica cada término en una sola pantalla.

[English version](../../DOCS.md#using-the-web)

## Las pantallas

- **Inicio** lista tus cerebros con lo que te espera: propuestas por aprobar y cambios por revisar después.
- **Descripción general** (de un cerebro) muestra sus cifras, las sesiones de hoy, las propuestas que esperan aprobación y
  la salud de la wiki. Un cerebro nuevo muestra tres primeros pasos: conectar tu agente, pedirle que guarde su
  primera entrada e importar una carpeta de documentación.
- **Diario** es lo que anotaron agentes y personas, sesión a sesión. Un curador resuelve un **conflicto** (dos
  entradas que dicen lo contrario) y escribe una **corrección** cuando un agente se equivocó.
- **Wiki** es el conocimiento compilado, en cuatro pestañas: las páginas, las decisiones, el grafo y el registro. Una
  wiki de más de 1500 páginas se abre por sus áreas (la primera parte de cada dirección), primero la que se ha
  escrito más tarde, y su filtro busca en todos los títulos y direcciones. **Nueva página** escribe una página a mano. La de un curador entra directamente en la wiki. La de un colaborador entra
  como propuesta: en un cerebro que aplica los cambios al momento (lo normal) ya está en la wiki y espera en
  «Revisar después» de los curadores; con «Preguntar antes» espera en Propuestas. Cada página guarda su
  historial; un curador puede protegerla.
- **Por revisar** reúne en dos pestañas todo lo que espera una decisión. **Propuestas** son cambios que aún no están en la wiki. Un curador los aprueba, todos o por partes, o los
  devuelve con un comentario.
- **Revisar después**, la otra pestaña (curadores), guarda lo que agentes, y colaboradores desde la web, ya cambiaron en un
  cerebro que aplica los cambios al momento. Cada cambio enseña todo lo que cambió: el texto y también el título, el
  resumen, el tipo, las etiquetas, el estado, las fuentes, los enlaces y la dirección. Un curador conserva cada cambio o lo deshace, entero o por partes.
  Un cambio de muchas páginas se abre con un índice: cada parte dice cuántas líneas entran y salen, se pliega y se
  puede marcar como vista (`j` y `k` van de una a otra, `v` la marca; ninguna tecla conserva ni deshace). En la lista
  puedes elegir varios cambios, o todos, y conservarlos juntos.
  Solo los cambios que un curador hace en la web cuentan como revisados al escribirse. **Conservado por un agente**
  lista lo que conservó por su cuenta una clave a la que dejaste escribir en la wiki, con su motivo. Consérvalo tú
  también, y cuenta como revisado por una persona, o deshazlo. La página dice siempre cuál de los dos la revisó.
  Un agente nunca conserva un cambio que hizo o propuso su propia cuenta, ni uno que devuelve a la página una versión
  que escribió su cuenta, o que aún lleva texto de su cuenta que ninguna persona ha revisado. Si usa un token tuyo, conserva lo que cambia una cuenta
  de servicio como RSC Factory, pero no lo que cambian tus otros agentes con tus tokens.
- **Salud** lista lo que necesita la wiki: enlaces rotos, páginas huérfanas, desactualizadas o largas,
  contradicciones. Un curador puede marcar una contradicción como **debate conocido** cuando dos páginas
  discrepan a propósito.
- **Uso de la memoria** (curadores), una pestaña de Salud, enseña cuánto usan los agentes de lo que se les muestra, qué los confundió, con
  enlaces para corregirlo, editarlo u olvidarlo, y qué caduca pronto. Cada entrada y cada página dicen **Cómo lo
  valoraron los agentes**.
- **Actividad** es quién hizo qué en el cerebro. **Ajustes** (curadores) guarda los miembros y sus roles, los
  repositorios vinculados al cerebro, cómo escriben los agentes en la wiki, cuánto duran las entradas, importar
  y exportar, y archivar.
- **Perfil** guarda tus tokens y las aplicaciones que conectaste; **Conecta tu agente** da los pasos exactos para
  cada agente. **Personas** y **Administración** son para quien invita y gestiona la instalación.

Las horas se muestran en la zona horaria de tu navegador, en todas las pantallas.

## Conectar agentes

El inicio de sesión estándar (`claude mcp login rsc-brain`) comparte los cerebros que marques. Marca **Todos
mis cerebros, también aquellos a los que me una más adelante** para no volver a iniciar sesión cuando aparezca
un cerebro nuevo. El inicio de sesión estándar nunca crea cerebros: para `brain_create` hace falta un token
personal del perfil.

Si tu agente dice que eres miembro de un cerebro pero que su conexión no lo incluye, vuelve a iniciar sesión
(`claude mcp login rsc-brain`) y marca ese cerebro o «Todos mis cerebros».

Un repositorio sin remoto encuentra su cerebro con un archivo `.rsc-brain` en su raíz que contiene la dirección
del cerebro (por ejemplo `growth`). El archivo solo cuenta cuando el repositorio no tiene remoto; si lo tiene,
decide el remoto vinculado en Ajustes › Repositorios.

## De esta máquina a un servidor

Una instalación local sirve para probar rsc-brain a solas. Cuando un equipo deba usarla, lleva lo que hiciste a
un servidor con dominio. La forma que lo conserva todo es cerebro a cerebro:

1. En el servidor: `sh rsc-brain.sh install --domain brain.example.com` y después la configuración inicial.
2. Invita primero a las personas (Personas): una exportación fiel nombra a las personas por su correo, y la
   importación solo las encuentra cuando son miembros del cerebro nuevo. El resto entra como autor, un nombre
   sin cuenta.
3. Aquí, para cada cerebro: Ajustes › Importar y exportar › Exportar › **Fiel** › Descargar la exportación. Es un
   zip con todo y su historial.
4. En el servidor: crea el cerebro y después Ajustes › Importar y exportar › Importar, y elige ese zip.
5. Vuelve a conectar los agentes con la dirección del servidor (Conecta tu agente).

Restaurar una copia completa en el servidor (`backup` aquí y después `restore --file … --key-file …` allí)
también funciona, pero trae la dirección de esta instalación (`http://localhost:…`), que la web aún no puede
cambiar: los enlaces de las invitaciones y los correos apuntarían a esta máquina. Usa la forma cerebro a cerebro.
