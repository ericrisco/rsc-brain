// The scene drawn with WebGL 2: the body, its points, threads and fibres into two pictures (the body and what
// shines), the glow blurred, and all laid over the ground. It knows nothing of the page or of time passing.

import type { Activity } from './activity.ts'
import type { Surface } from './anatomy.ts'
import type { Palette } from './colours.ts'
import { type Dots, fibre, type Network, threads } from './network.ts'
import type { Tier } from './pace.ts'
import { seeded } from './random.ts'
import {
  BODY_FRAGMENT,
  BODY_VERTEX,
  DOT_FRAGMENT,
  DOT_VERTEX,
  DOWN_FRAGMENT,
  FIBRE_VERTEX,
  LAST_FRAGMENT,
  LIGHTS,
  LINE_FRAGMENT,
  SCREEN_VERTEX,
  THREAD_VERTEX,
  UP_FRAGMENT,
} from './shaders.ts'
import { type Lean, matrices } from './view.ts'

type GL = WebGL2RenderingContext
type Program = { program: WebGLProgram; at: (name: string) => WebGLUniformLocation | null }
type Picture = { frame: WebGLFramebuffer; texture: WebGLTexture; width: number; height: number }

const STEPS = 26
const STRANDS = 6

function compile(gl: GL, vertex: string, fragment: string): Program {
  const program = gl.createProgram()
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const s = gl.createShader(kind) as WebGLShader
    gl.shaderSource(s, source)
    gl.compileShader(s)
    gl.attachShader(program, s)
    gl.deleteShader(s)
  }
  gl.linkProgram(program)
  const known = new Map<string, WebGLUniformLocation | null>()
  return {
    program,
    at: (name) => {
      if (!known.has(name)) known.set(name, gl.getUniformLocation(program, name))
      return known.get(name) ?? null
    },
  }
}

export type Shot = {
  time: number
  lean: Lean
  // Where the pointer is on the picture (-1 to 1, up is 1) and how much it counts (0 when it is away).
  pointer: { x: number; y: number; on: number }
  // The part of the height left free at the top.
  clear: number
}

export class Drawing {
  readonly gl: GL
  #programs: Record<'body' | 'dots' | 'threads' | 'fibres' | 'down' | 'up' | 'last', Program>
  #body: WebGLVertexArrayObject
  #coarse: WebGLVertexArrayObject
  #dots: WebGLVertexArrayObject
  #threads: WebGLVertexArrayObject
  #fibres: WebGLVertexArrayObject
  #nothing: WebGLVertexArrayObject
  #counts: { body: number; coarse: number; dots: number; threads: number; fibres: number }
  #runs: WebGLTexture
  #runData: Float32Array<ArrayBuffer>
  #version = -1
  #links: number
  #net: Network
  // The pictures it draws into, made again when the size or the tier changes.
  #many: { frame: WebGLFramebuffer; buffers: WebGLRenderbuffer[] } | null = null
  #bodyPicture: Picture | null = null
  #shinePicture: Picture | null = null
  #blooms: Picture[] = []
  #float: boolean
  #width = 0
  #height = 0
  #tier: Tier | null = null

  constructor(gl: GL, surface: Surface, dots: Dots, net: Network) {
    this.gl = gl
    this.#net = net
    this.#float = Boolean(
      gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float'),
    )
    this.#programs = {
      body: compile(gl, BODY_VERTEX, BODY_FRAGMENT),
      dots: compile(gl, DOT_VERTEX, DOT_FRAGMENT),
      threads: compile(gl, THREAD_VERTEX, LINE_FRAGMENT),
      fibres: compile(gl, FIBRE_VERTEX, LINE_FRAGMENT),
      down: compile(gl, SCREEN_VERTEX, DOWN_FRAGMENT),
      up: compile(gl, SCREEN_VERTEX, UP_FRAGMENT),
      last: compile(gl, SCREEN_VERTEX, LAST_FRAGMENT),
    }
    for (const p of Object.values(this.#programs))
      if (!gl.getProgramParameter(p.program, gl.LINK_STATUS))
        throw new Error(gl.getProgramInfoLog(p.program) ?? 'a program of the scene does not link')

    const buffer = (data: Float32Array | Uint32Array, kind: number = gl.ARRAY_BUFFER) => {
      const b = gl.createBuffer()
      gl.bindBuffer(kind, b)
      gl.bufferData(kind, data as Float32Array<ArrayBuffer>, gl.STATIC_DRAW)
      return b
    }
    const attribute = (b: WebGLBuffer, place: number, size: number) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, b)
      gl.enableVertexAttribArray(place)
      gl.vertexAttribPointer(place, size, gl.FLOAT, false, 0, 0)
    }
    const fold = new Float32Array(surface.height.length * 2)
    for (let i = 0; i < surface.height.length; i++) {
      fold[i * 2] = surface.height[i] as number
      fold[i * 2 + 1] = surface.part[i] as number
    }
    const position = buffer(surface.position)
    const normal = buffer(surface.normal)
    const folds = buffer(fold)
    const mesh = (index: Uint32Array) => {
      const v = gl.createVertexArray()
      gl.bindVertexArray(v)
      attribute(position, 0, 3)
      attribute(normal, 1, 3)
      attribute(folds, 2, 2)
      buffer(index, gl.ELEMENT_ARRAY_BUFFER)
      gl.bindVertexArray(null)
      return v
    }
    this.#body = mesh(surface.index)
    this.#coarse = mesh(surface.coarse)

    const dotPosition = buffer(dots.position)
    const dotNormal = buffer(dots.normal)
    const dotLook = buffer(dots.look)
    this.#dots = gl.createVertexArray()
    gl.bindVertexArray(this.#dots)
    attribute(dotPosition, 0, 3)
    attribute(dotNormal, 1, 3)
    attribute(dotLook, 2, 4)

    const pairs = threads(dots, 9000, 3, 6)
    this.#threads = gl.createVertexArray()
    gl.bindVertexArray(this.#threads)
    attribute(dotPosition, 0, 3)
    attribute(dotNormal, 1, 3)
    buffer(pairs, gl.ELEMENT_ARRAY_BUFFER)

    const line: number[] = []
    const along: number[] = []
    const random = seeded(23)
    net.links.forEach((link, l) => {
      for (let s = 0; s < STRANDS; s++) {
        const path = fibre(net, link, STEPS, s === 0 ? 0 : 7 + link.length * 0.07, random)
        const share = s === 0 ? 1 : 0.35 + 0.4 * random()
        for (let i = 0; i < STEPS; i++)
          for (const k of [i, i + 1]) {
            line.push(path[k * 3] as number, path[k * 3 + 1] as number, path[k * 3 + 2] as number)
            along.push(k / STEPS, l, share)
          }
      }
    })
    this.#fibres = gl.createVertexArray()
    gl.bindVertexArray(this.#fibres)
    attribute(buffer(Float32Array.from(line)), 0, 3)
    attribute(buffer(Float32Array.from(along)), 1, 3)
    this.#nothing = gl.createVertexArray()
    gl.bindVertexArray(null)
    this.#counts = {
      body: surface.index.length,
      coarse: surface.coarse.length,
      dots: dots.count,
      threads: pairs.length,
      fibres: line.length / 3,
    }

    this.#links = net.links.length
    this.#runData = new Float32Array(this.#links * 8).fill(-1)
    this.#runs = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.#runs)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.#links, 2, 0, gl.RGBA, gl.FLOAT, this.#runData)
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST)
  }

  #picture(width: number, height: number, float: boolean): Picture {
    const gl = this.gl
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    const format = float && this.#float ? gl.RGBA16F : gl.RGBA8
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height)
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR)
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE)
    const frame = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    return { frame, texture, width, height }
  }

  #letGo(): void {
    const gl = this.gl
    for (const p of [this.#bodyPicture, this.#shinePicture, ...this.#blooms])
      if (p) {
        gl.deleteFramebuffer(p.frame)
        gl.deleteTexture(p.texture)
      }
    if (this.#many) {
      gl.deleteFramebuffer(this.#many.frame)
      for (const b of this.#many.buffers) gl.deleteRenderbuffer(b)
    }
    this.#blooms = []
    this.#many = null
  }

  size(width: number, height: number, tier: Tier): void {
    if (width === this.#width && height === this.#height && tier === this.#tier) return
    const gl = this.gl
    this.#letGo()
    this.#width = width
    this.#height = height
    this.#tier = tier
    this.#bodyPicture = this.#picture(width, height, false)
    this.#shinePicture = this.#picture(width, height, true)
    let w = width
    let h = height
    for (let i = 0; i < tier.blooms; i++) {
      w = Math.max(2, w >> 1)
      h = Math.max(2, h >> 1)
      this.#blooms.push(this.#picture(w, h, true))
    }
    const frame = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
    const buffers = (
      [
        [gl.RGBA8, gl.COLOR_ATTACHMENT0],
        [this.#float ? gl.RGBA16F : gl.RGBA8, gl.COLOR_ATTACHMENT1],
        [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT],
      ] as const
    ).map(([format, place]) => {
      const b = gl.createRenderbuffer()
      gl.bindRenderbuffer(gl.RENDERBUFFER, b)
      const most = gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES) as Int32Array | null
      gl.renderbufferStorageMultisample(
        gl.RENDERBUFFER,
        Math.min(tier.samples, most?.[0] ?? 0),
        format,
        width,
        height,
      )
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, place, gl.RENDERBUFFER, b)
      return b
    })
    this.#many = { frame, buffers }
  }

  #lights(activity: Activity, time: number): { light: Float32Array; info: Float32Array } {
    const light = new Float32Array(LIGHTS * 4)
    const info = new Float32Array(LIGHTS * 2)
    activity.brightest(time, LIGHTS).forEach(({ hub, glow, age }, i) => {
      for (let k = 0; k < 3; k++) light[i * 4 + k] = this.#net.hubs[hub * 3 + k] as number
      light[i * 4 + 3] = glow
      info[i * 2] = age
      info[i * 2 + 1] = activity.tint[hub] as number
    })
    return { light, info }
  }

  #upload(activity: Activity): void {
    if (activity.version === this.#version) return
    this.#version = activity.version
    const gl = this.gl
    const d = this.#runData
    for (const r of activity.runs) {
      const link = this.#net.links[r.link] as Network['links'][number]
      d.set([r.start, r.end, link.a === r.from ? 1 : 0, r.power], r.link * 4)
      d[(this.#links + r.link) * 4] = r.tint
    }
    gl.bindTexture(gl.TEXTURE_2D, this.#runs)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.#links, 2, gl.RGBA, gl.FLOAT, d)
  }

  draw(shot: Shot, activity: Activity, colours: Palette): void {
    const gl = this.gl
    const tier = this.#tier
    if (!tier || !this.#many || !this.#bodyPicture || !this.#shinePicture) return
    const aspect = this.#width / this.#height
    const eye = matrices(aspect, shot.time, shot.lean, shot.clear)
    const look = colours.look === 'dark' ? 0 : colours.look === 'light' ? 1 : 2
    const { light, info } = this.#lights(activity, shot.time)
    gl.activeTexture(gl.TEXTURE0)
    this.#upload(activity)

    const use = (p: Program) => {
      gl.useProgram(p.program)
      gl.uniformMatrix4fv(p.at('uView'), false, eye.view)
      gl.uniformMatrix4fv(p.at('uProjection'), false, eye.projection)
      gl.uniform1i(p.at('uLook'), look)
      gl.uniform1f(p.at('uTime'), shot.time)
      gl.uniform1f(p.at('uAspect'), aspect)
      gl.uniform3fv(p.at('uGround'), colours.ground)
      gl.uniform3fv(p.at('uAccent'), colours.accent)
      gl.uniform3fv(p.at('uInk'), colours.ink)
      gl.uniform3fv(p.at('uHot'), colours.hot)
      gl.uniform3fv(p.at('uCool'), colours.cool)
      gl.uniform4fv(p.at('uLight[0]'), light)
      gl.uniform2fv(p.at('uLightInfo[0]'), info)
      gl.uniform2f(p.at('uPointer'), shot.pointer.x, shot.pointer.y)
      gl.uniform1f(p.at('uPointerOn'), shot.pointer.on)
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#many.frame)
    gl.viewport(0, 0, this.#width, this.#height)
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1])
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0])
    gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0])
    gl.enable(gl.DEPTH_TEST)
    gl.depthMask(true)
    gl.clearBufferfv(gl.DEPTH, 0, [1])
    gl.enable(gl.CULL_FACE)
    gl.disable(gl.BLEND)
    use(this.#programs.body)
    gl.bindVertexArray(tier.coarse ? this.#coarse : this.#body)
    gl.drawElements(gl.TRIANGLES, tier.coarse ? this.#counts.coarse : this.#counts.body, gl.UNSIGNED_INT, 0)

    gl.disable(gl.CULL_FACE)
    gl.depthMask(false)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE)
    use(this.#programs.threads)
    gl.bindVertexArray(this.#threads)
    gl.drawElements(gl.LINES, this.#counts.threads, gl.UNSIGNED_INT, 0)
    use(this.#programs.dots)
    // A point of size 1 is 0.8 mm across, whatever the size of the picture.
    gl.uniform1f(this.#programs.dots.at('uScale'), (0.8 * eye.focal * this.#height) / 2)
    gl.bindVertexArray(this.#dots)
    gl.drawArrays(gl.POINTS, 0, Math.floor(this.#counts.dots * tier.dots))
    // The fibres are inside: they are seen through the body.
    gl.disable(gl.DEPTH_TEST)
    use(this.#programs.fibres)
    gl.bindTexture(gl.TEXTURE_2D, this.#runs)
    gl.uniform1i(this.#programs.fibres.at('uRuns'), 0)
    gl.bindVertexArray(this.#fibres)
    gl.drawArrays(gl.LINES, 0, this.#counts.fibres)
    gl.disable(gl.BLEND)

    // The samples of each pixel become one, for each of the two pictures.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.#many.frame)
    for (const [place, to] of [
      [gl.COLOR_ATTACHMENT0, this.#bodyPicture],
      [gl.COLOR_ATTACHMENT1, this.#shinePicture],
    ] as const) {
      gl.readBuffer(place)
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to.frame)
      gl.blitFramebuffer(
        0,
        0,
        this.#width,
        this.#height,
        0,
        0,
        this.#width,
        this.#height,
        gl.COLOR_BUFFER_BIT,
        gl.NEAREST,
      )
    }
    gl.bindVertexArray(this.#nothing)

    const { down, up, last } = this.#programs
    const pass = (p: Program, from: Picture, to: Picture) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame)
      gl.viewport(0, 0, to.width, to.height)
      gl.bindTexture(gl.TEXTURE_2D, from.texture)
      gl.uniform1i(p.at('uFrom'), 0)
      gl.uniform2f(p.at('uStep'), 0.5 / from.width, 0.5 / from.height)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    gl.useProgram(down.program)
    let from = this.#shinePicture
    for (const b of this.#blooms) {
      pass(down, from, b)
      from = b
    }
    gl.useProgram(up.program)
    gl.uniform1f(up.at('uGain'), 1)
    gl.enable(gl.BLEND)
    for (let i = this.#blooms.length - 1; i > 0; i--)
      pass(up, this.#blooms[i] as Picture, this.#blooms[i - 1] as Picture)
    gl.disable(gl.BLEND)

    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, this.#width, this.#height)
    use(last)
    ;[this.#bodyPicture, this.#shinePicture, this.#blooms[0] ?? this.#shinePicture].forEach((p, i) => {
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D, p.texture)
    })
    gl.uniform1i(last.at('uBody'), 0)
    gl.uniform1i(last.at('uShine'), 1)
    gl.uniform1i(last.at('uBloom'), 2)
    gl.uniform1f(last.at('uBloomGain'), this.#blooms.length ? 1.6 / this.#blooms.length : 0)
    gl.uniform2f(last.at('uMiddle'), 0.5, 0.53 - shot.clear / 2)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindVertexArray(null)
  }

  close(): void {
    this.#letGo()
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
