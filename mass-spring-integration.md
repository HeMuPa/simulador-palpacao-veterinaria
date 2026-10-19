# Connecting the Mass-Spring Model to the 3D Simulation

How the nonlinear mass-spring model (Basafa, Sefati & Okamura, 2011) plugs into the Babylon.js scene and the feline 3D model.

**Core idea:** the physics never touches the detailed 3D model. It runs on a **coarse tetrahedral mesh** built from it. The detailed mesh is **embedded** (skinned) in that coarse mesh and follows it, and the mouse or gamepad drives a **probe** that applies forces to the physics.

> §12 maps each term of the paper's equations onto this specific GLB (with measured values), and §13 describes how each organ is modelled differently.

---

## 1. Big picture

```mermaid
flowchart LR
    subgraph OFFLINE["Offline (Python, run once)"]
        GLB["Reference GLB<br/>2.26M triangles, mm"]
        DISP["Display mesh per organ<br/>~20–50k triangles"]
        PHYS["Physics mesh per organ<br/>~1k nodes, tetrahedra"]
        GLB -->|"split by material,<br/>decimate"| DISP
        GLB -->|"close, decimate,<br/>tetrahedralize"| PHYS
    end

    subgraph RUNTIME["Runtime (browser)"]
        subgraph BABYLON["Babylon.js (render + input)"]
            MESH["Organ mesh<br/>(what you see)"]
            PICK["Picking<br/>mouse / gamepad"]
            UI["Force gauge, colors,<br/>vibration"]
        end
        subgraph PHYSICS["Physics core (pure TS)"]
            SB["SoftBody<br/>nodes + springs"]
            STEP["step(dt)<br/>eq. 1 + eq. 2"]
        end
        EMB["Embedding<br/>tetrahedron + 4 weights<br/>per display vertex"]
    end

    DISP --> MESH
    PHYS --> SB
    MESH -.->|"computed once at load"| EMB
    SB -.->|"computed once at load"| EMB

    PICK -->|"probe"| STEP
    SB <--> STEP
    STEP -->|"node positions"| EMB
    EMB -->|"deformed vertices"| MESH
    STEP -->|"force"| UI
```

Two meshes, two jobs:

| | Display mesh | Physics mesh |
|---|---|---|
| Source | Reference GLB, decimated | Reference GLB, closed + heavily decimated + tetrahedralized |
| Size | ~20–50k triangles | ~500–2k nodes |
| Owner | Babylon | Physics core |
| Purpose | Look good | Compute deformation and forces |
| Updated by | The embedding, every frame | `step()`, every substep |

---

## 2. Offline pipeline: from the reference model to a physics mesh

```mermaid
flowchart TD
    A["A04 / normal_feline_anatomy GLB<br/>47 meshes named Object_0…46"] --> B{"Group by material<br/>default_09c_Kidneys_1,<br/>default_10_Bladder_1, …"}
    B --> C["One surface per organ"]
    C --> D["Display path:<br/>gltf-transform<br/>simplify + compress"]
    D --> D2["organs.glb<br/>one mesh per organ"]
    C --> E["Physics path:<br/>pymeshlab<br/>close holes, decimate to 500–2k vertices"]
    E --> F["pytetwild<br/>tetrahedralize"]
    F --> G["PyVista<br/>inspect quality"]
    G --> H["kidney.sim.bin<br/>nodes N×3, tets M×4<br/>same local frame as the GLB mesh"]
```

> Keep both outputs in the **same coordinate frame** (the organ mesh's local space) so physics and display line up without extra math.

---

## 3. Building the simulation data at load time

```mermaid
flowchart LR
    T["tets M×4"] --> E1["Extract unique edges<br/>(6 per tetrahedron)"]
    E1 --> S["Springs<br/>a, b, rest length l0"]
    T --> V["Tetrahedron volume × density"]
    V --> M["Lumped mass<br/>¼ of each tetrahedron's mass to each of its nodes"]
    N["nodes N×3 (mm)"] --> U["× 0.001 → metres (SI)"]
    U --> X["x: positions"]
    R["Anchor rule<br/>e.g. dorsal face of kidney"] --> F["invMass = 0<br/>for fixed nodes"]
    S & M & X & F --> SB["SoftBody"]
```

```mermaid
classDiagram
    class SoftBody {
        +number n
        +Float32Array x  positions, 3n
        +Float32Array v  velocities, 3n
        +Float32Array f  force accumulator, 3n
        +Float32Array invMass  0 = fixed
        +Uint32Array springA
        +Uint32Array springB
        +Float32Array rest  l0 per spring
        +Uint32Array surfaceNodes
        +TissueParams params
    }
    class TissueParams {
        +number k1
        +number k2
        +number epsC  critical strain
        +number damping  b
    }
    class Probe {
        +Vector3 origin  local, metres
        +Vector3 normal
        +number depth
        +number radius
        +boolean active
        +Vector3 reaction
    }
    class Embedding {
        +Uint32Array tetOf  per display vertex
        +Float32Array weights  4 per display vertex
    }
    SoftBody --> TissueParams
    Embedding ..> SoftBody : reads x
    Probe ..> SoftBody : adds to f
```

---

## 4. The equations

### Eq. (1): the nonlinear spring force

With `Δl = l − l0`, `x = |Δl|` and `xc = εc · l0`:

```mermaid
flowchart TD
    IN["Spring with current length l<br/>and rest length l0"] --> DL["Δl = l − l0<br/>x = |Δl|<br/>xc = εc · l0"]
    DL --> Q{"x ≤ xc ?"}
    Q -->|"yes: small strain,<br/>nonlinear region"| NL["mag = K1·x + K2·x³"]
    Q -->|"no: large strain,<br/>linear region"| LIN["mag = A + B·(x − xc)<br/>A = K1·xc + K2·xc³<br/>B = K1 + 3·K2·xc²"]
    NL --> OUT["F = sign(Δl) · mag · l0<br/>(× l0: shorter springs are softer)"]
    LIN --> OUT
```

`A` and `B` make the curve **C¹-continuous**: same value and same slope at `xc`.

```ts
function springForce(dl: number, l0: number, k1: number, k2: number, epsC: number): number {
  const x = Math.abs(dl), xc = epsC * l0;
  const mag = x <= xc
    ? k1 * x + k2 * x * x * x
    : (k1 * xc + k2 * xc ** 3) + (k1 + 3 * k2 * xc * xc) * (x - xc);
  return Math.sign(dl) * mag * l0;
}
```

### Eq. (2): equation of motion for each node

$$M_i \ddot r_i + b_i \dot r_i + \sum_j F_{ij}\,\frac{r_i - r_j}{|r_i - r_j|} = F^{ext}_i$$

```mermaid
flowchart TD
    S0(["step(dt)"]) --> Z["f ← 0"]
    Z --> EXT["Add external forces<br/>probe · pressure · gravity"]
    EXT --> LOOP["For each spring (a, b)"]
    LOOP --> L1["d = x_a − x_b<br/>l = |d|"]
    L1 --> L2["F = springForce(l − l0)  ← eq. 1"]
    L2 --> L3["f_a −= F · d/l<br/>f_b += F · d/l"]
    L3 --> MORE{"more springs?"}
    MORE -->|yes| LOOP
    MORE -->|no| NODES["For each node k"]
    NODES --> FIX{"invMass = 0?<br/>(fixed)"}
    FIX -->|yes| SKIP["skip"]
    FIX -->|no| INT["a = (f − b·v) / M  ← eq. 2<br/>v += a·dt<br/>x += v·dt"]
    SKIP --> NM{"more nodes?"}
    INT --> NM
    NM -->|yes| NODES
    NM -->|no| DONE(["return"])
```

```ts
function step(b: SoftBody, dt: number, fExt: (b: SoftBody) => void) {
  const { x, v, f, invMass, springA, springB, rest, params: p } = b;
  f.fill(0);
  fExt(b);
  for (let s = 0; s < rest.length; s++) {
    const i = springA[s] * 3, j = springB[s] * 3;
    const dx = x[i] - x[j], dy = x[i+1] - x[j+1], dz = x[i+2] - x[j+2];
    const len = Math.hypot(dx, dy, dz);
    const F = springForce(len - rest[s], rest[s], p.k1, p.k2, p.epsC) / len;
    f[i] -= F*dx; f[i+1] -= F*dy; f[i+2] -= F*dz;
    f[j] += F*dx; f[j+1] += F*dy; f[j+2] += F*dz;
  }
  for (let k = 0; k < b.n; k++) {
    const w = invMass[k]; if (w === 0) continue;
    for (let c = 0; c < 3; c++) {
      const i = k * 3 + c;
      v[i] += dt * w * (f[i] - p.damping * v[i]);
      x[i] += dt * v[i];
    }
  }
}
```

> **Integrator:** semi-implicit Euler with small substeps (dt ≈ 0.2–0.5 ms). If it is unstable at the stiffness you need, replace **only** `step()` with implicit Euler + conjugate gradient, or XPBD. The rest of the system doesn't change.

---

## 5. Embedding: making the detailed mesh follow the physics

Each display vertex lives inside one tetrahedron and is described by **4 barycentric weights**: how much each corner of the tetrahedron pulls on it.

```mermaid
flowchart LR
    subgraph TET["Tetrahedron (physics)"]
        N0(("x0"))
        N1(("x1"))
        N2(("x2"))
        N3(("x3"))
    end
    P["Display vertex p"]
    N0 -->|"w0"| P
    N1 -->|"w1"| P
    N2 -->|"w2"| P
    N3 -->|"w3"| P
    P --> EQ["p = w0·x0 + w1·x1 + w2·x2 + w3·x3<br/>w0 + w1 + w2 + w3 = 1"]
```

### Once, at load time

```mermaid
flowchart TD
    A["Read display vertices from Babylon<br/>mesh.getVerticesData(Position)"] --> B["Build a uniform grid<br/>over tetrahedron bounding boxes"]
    B --> C["For each display vertex p"]
    C --> D{"Inside some tetrahedron?"}
    D -->|yes| E["Solve for w1, w2, w3<br/>w0 = 1 − w1 − w2 − w3"]
    D -->|"no (coarse mesh<br/>slightly smaller)"| F["Use nearest tetrahedron<br/>weights may extrapolate slightly"]
    E --> G["Store tetOf[v], weights[v·4..v·4+3]"]
    F --> G
```

> Compute this **in the browser from Babylon's own vertex buffer**, so the vertex order is guaranteed to match what is drawn.

### Every frame

```mermaid
flowchart LR
    X["SoftBody.x<br/>(deformed nodes)"] --> W["For each display vertex:<br/>p = Σ w_k · x_tet[k]"]
    W --> U["÷ UNIT → back to mm"]
    U --> P1["mesh.updateVerticesData(Position)"]
    P1 --> N1["VertexData.ComputeNormals"]
    N1 --> P2["mesh.updateVerticesData(Normal)"]
    P2 --> BB["mesh.refreshBoundingInfo()<br/>(keeps picking accurate)"]
```

---

## 6. Interaction: from the mouse to a force in the equations

### Coordinate frames

```mermaid
flowchart LR
    SCR["Screen<br/>pointerX, pointerY"] -->|"scene.pick"| WLD["World space<br/>pickedPoint, normal"]
    WLD -->|"× inverse(world matrix)"| LOC["Organ local space (mm)"]
    LOC -->|"× 0.001"| SIM["Simulation space (m)"]
    SIM -->|"÷ 0.001"| LOC2["Local space (mm)"]
    LOC2 -->|"Babylon world matrix"| RENDER["Rendered on screen"]
```

> The glTF loader adds a `__root__` node with handedness and scale changes. Always go **into** local space with the inverse world matrix; never move the physics into world space.

### Probe life cycle

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Contact: pointer down on organ - store origin and normal
    Contact --> Pressing: drag or trigger - depth increases
    Pressing --> Pressing: probe force applied every substep
    Pressing --> Idle: pointer up or trigger released
    Contact --> Idle: pointer up
```

### One interaction, end to end

```mermaid
sequenceDiagram
    actor U as User
    participant B as Babylon (input)
    participant P as Probe
    participant S as Physics step()
    participant E as Embedding
    participant M as Organ mesh
    participant F as Feedback UI

    U->>B: click on kidney
    B->>B: scene.pick → pickedPoint, normal (world)
    B->>P: origin, normal → local space, metres
    U->>B: drag down / pull trigger
    B->>P: depth = f(pixels or trigger)
    loop every substep (~0.5 ms)
        S->>P: probeForce(body)
        P->>S: penalty forces added to f on nodes inside the sphere
        P->>P: reaction += −(those forces)
        S->>S: springs (eq. 1) + integrate (eq. 2)
    end
    S->>E: node positions x
    E->>M: deformed vertices + normals
    P->>F: reaction force
    F->>U: gauge, color map, vibration, pseudo-haptic slowdown
```

### Two ways to apply the probe

```mermaid
flowchart TD
    Q{"Which probe model?"}
    Q -->|"A: Kinematic node<br/>(paper's method)"| A1["Nearest surface node<br/>moves with the tool"]
    A1 --> A2["Reaction = internal spring force<br/>on that node"]
    A2 --> A3["Use for: debugging<br/>a single-point press"]
    Q -->|"B: Penalty sphere<br/>(fingertip)"| B1["Every surface node within radius r<br/>is pushed out: K_c·(r − d)"]
    B1 --> B2["Reaction = −Σ pushes"]
    B2 --> B3["Use for: organs<br/>(pressure spread over an area)"]
```

> The fingertip radius must be **larger than the spacing between physics nodes** (~3–5 mm for the kidney), or it slips between nodes.

### What the reaction force drives

```mermaid
flowchart LR
    R["probe.reaction<br/>(component along the normal)"] --> G["Force gauge"]
    R --> C["Force vs displacement graph"]
    R --> H["Strain color map"]
    R --> PH["Pseudo-haptics:<br/>depth step ÷ (1 + α·|F|)"]
    R --> VB["Gamepad vibration ∝ |F|"]
```

---

## 7. Frame loop: fixed-timestep physics inside Babylon's render loop

```mermaid
sequenceDiagram
    participant E as Babylon engine
    participant L as onBeforeRender
    participant S as step()
    participant M as syncMesh()
    participant UI as UI

    E->>L: new frame (~16.7 ms at 60 fps)
    L->>L: acc += min(frameDt, 1/30 s)
    loop while acc ≥ DT (0.5 ms → ~33×)
        L->>S: step(body, DT, probeForce)
        L->>L: acc −= DT
    end
    L->>M: embed + update vertices/normals
    L->>UI: update gauge, colors, vibration
    E->>E: render
```

```ts
const DT = 0.0005; let acc = 0;
scene.onBeforeRenderObservable.add(() => {
  acc += Math.min(engine.getDeltaTime() / 1000, 1 / 30);
  while (acc >= DT) { step(body, DT, probeForce); acc -= DT; }
  syncMesh();
  ui.update(probe.reaction, probe.depth);
});
```

> Start on the main thread. If physics plus rendering drops below 60 fps, move `step()` into a **Web Worker**: only the probe goes in and `x` plus the reaction come out.

---

## 8. Bladder: same structure plus pressure

```mermaid
flowchart TD
    SURF["Surface-only mesh<br/>triangles; springs on the edges"] --> VOL["V = Σ over triangles of x0·(x1 × x2) / 6"]
    FULL["Fullness slider"] --> V0["V0 (rest volume)<br/>kP (stiffness)"]
    VOL --> PR["P = kP · (V0 / V − 1)"]
    V0 --> PR
    PR --> FT["Per triangle:<br/>f = P · (x1−x0)×(x2−x0) / 2"]
    FT --> DIST["Add f/3 to each vertex<br/>(outward)"]
    DIST --> EXTF["Goes into fExt<br/>alongside the probe"]
    EXTF --> STEP["Same step() as the kidney"]
```

Higher fullness → more pressure → more resistance under the probe ("stiffer when full"), **with no change to the spring code**. See §13.2 for the refined version (wall pre-stretch + volume term).

---

## 9. Where each piece lives

```mermaid
flowchart TB
    subgraph tools["tools/ (Python, offline)"]
        t1["split_organs.py"]
        t2["build_physics_mesh.py"]
        t3["fit_params.py (FEBio curves)"]
    end
    subgraph physics["src/physics/ (pure TS, no Babylon)"]
        p1["springForce.ts  — eq. 1"]
        p2["softBody.ts  — build from nodes/tets"]
        p3["step.ts  — eq. 2 integrator"]
        p4["probe.ts  — contact force"]
        p5["pressure.ts  — bladder"]
    end
    subgraph render["src/render/ (Babylon)"]
        r1["scene.ts  — load organs, camera, modes"]
        r2["embedding.ts  — weights + syncMesh"]
    end
    subgraph interaction["src/interaction/ (Babylon)"]
        i1["pointer.ts  — picking → probe"]
        i2["gamepad.ts  — stick/trigger, vibration"]
    end
    subgraph ui["src/ui/ (Babylon GUI)"]
        u1["gauge, graph, sliders"]
    end
    tools --> physics
    physics --> render
    interaction --> physics
    physics --> ui
```

---

## 10. Pitfalls

| Pitfall | Fix |
|---|---|
| Physics and display don't line up | Export the physics mesh in the GLB mesh's local frame. Convert picks with the inverse world matrix |
| Embedding scrambles the mesh | Compute weights from Babylon's loaded vertex buffer, not offline |
| Organ is split into several meshes | Merge the `Object_*` chunks by material in the asset step: one mesh per organ |
| Simulation explodes | Smaller dt, more damping, or switch `step()` to implicit Euler / XPBD |
| Probe passes through the organ | Fingertip radius larger than node spacing, and higher `K_CONTACT` |
| Low fps | Only update the organ being touched. Move `step()` into a Web Worker |
| Unknown parameter values | Start from the paper's kidney curve on the kidney mesh (§11), then refine with FEBio curves or the professor's feel |

---

## 11. Sanity checks directly on the kidney

No separate cube test: the physics is checked on the real organ mesh.

```mermaid
flowchart LR
    K["Kidney physics mesh<br/>dorsal nodes fixed"] --> PR["Press the ventral surface<br/>small probe, 0 → 10 mm"]
    PR --> REC["Record force vs depth"]
    REC --> CMP{"Stable?<br/>Force in the range of the<br/>paper's kidney curve (§12.2)?"}
    CMP -->|yes| NEXT["Switch to the fingertip<br/>and move on to the next organ"]
    CMP -->|no| TUNE["Tune K1, K2, Δlc, damping, dt"]
    TUNE --> PR
```

Keep it as an automated test (Vitest) so later changes can't silently break stability.

---

## 12. Mapping the paper's equations onto the feline model

The paper tested **one cube of tissue poked by a needle**. We have **several organs of different shapes inside a cat, touched by a fingertip**. This section maps each element of the paper onto the 3D model, using values measured from `normal_feline_anatomy_-_digestive_system.glb`.

### 12.1 What the paper actually did (re-read from the PDF)

| Item | Paper (Basafa et al., 2011) |
|---|---|
| Geometry | 6 cm cube, **343 nodes (7×7×7) → 1 cm node spacing**, 1296 tetrahedra (216 cells × 6) |
| Springs | Tetrahedron edges, nonlinear biphasic (eq. 1), force scaled by rest length |
| Damping | One force per node, −b·v. Set by hand: "large enough for stability, not too large to create sluggishness" |
| Boundary | All faces fixed except the top |
| Probe | **Mid-point node of the top face** moved with the tool, **vertical motion only** |
| Output force | Vertical component of the external force on that node, × a **scaling factor** (stiff springs went unstable, so forces were scaled instead) |
| Travel | 30 mm stroke, 15 mm of it in contact |
| Tuning data | Goat kidney, liver and heart; **1.9 mm probe**; 2/5/10 mm/s (no rate dependence found, so only spring constants were tuned) |
| Integrator | Implicit central difference, 300 Hz |
| Parameter values | **Not published.** Only the curves in Fig. 5 |

Eq. (1) exactly as printed:

$$
F_{ij}(\Delta l_{ij}) =
\begin{cases}
(K_1\Delta l_{ij} + K_2\Delta l_{ij}^3)\,l^0_{ij} & \left|\dfrac{\Delta l_{ij}}{l^0_{ij}}\right| \le \Delta l_c \\[2mm]
\big(A + B(|\Delta l_{ij}| - l^0_{ij}\Delta l_c)\big)\,\mathrm{sgn}(\Delta l_{ij}) & \left|\dfrac{\Delta l_{ij}}{l^0_{ij}}\right| > \Delta l_c
\end{cases}
$$

Three details that matter when coding it:

1. **The switch depends on strain (Δl/l0), but the polynomial uses absolute deformation Δl.** So the units of K1 and K2 depend on your length unit. In SI, K1 is in N/m² and K2 in N/m⁴. Pick metres and never mix in millimetres.
2. **The l0 factor only appears explicitly in the first branch.** For the curve to be C¹-continuous, it must be folded into A and B: `A = l0·(K1·xc + K2·xc³)` and `B = l0·(K1 + 3·K2·xc²)`, with `xc = l0·Δlc`. The `springForce()` in §4 computes exactly this.
3. **Why the l0 factor exists.** A spring standing for a block of tissue of size l0 should have stiffness k ≈ E·area/length ≈ E·l0²/l0 = **E·l0**. Multiplying by l0 therefore makes **K1 act like an elastic modulus** (Pa). That is what lets the same parameters work, approximately, on meshes with different node spacing: the paper's cube (10 mm) and our organs (3–4 mm).

### 12.2 Reference curves to fit (read by eye from Fig. 5)

| Tissue | F at 5 mm | F at 10 mm | End of curve |
|---|---|---|---|
| Kidney (goat) | ≈ 0.1 N | ≈ 0.36 N | ≈ 0.38 N at 10.3 mm |
| Liver (goat) | ≈ 0.25 N | ≈ 1.0 N | ≈ 1.25 N at 11.3 mm |
| Heart (goat) | ≈ 1.0 N | ≈ 3.4 N | ≈ 6.3 N at 14 mm |

These were measured with a **1.9 mm probe**. A fingertip contact is about 10–15 mm wide. For indentation of an elastic body, force grows roughly in proportion to the contact radius, so expect **about 5–8× these forces** in the app for the same tissue and depth. This is expected, not a bug.

### 12.3 Symbol by symbol: paper → code → where it comes from in our model

```mermaid
flowchart LR
    subgraph PAPER["Paper symbol"]
        ri["r_i: node position"]
        l0["l0_ij: rest length"]
        Mi["M_i: node mass"]
        bi["b_i: damping"]
        K["K1, K2, Δlc"]
        Fext["F_ext: external force"]
        BCp["Fixed faces of the cube"]
        Pr["Top-centre node + vertical tool"]
        Sc["Force scaling factor"]
    end
    subgraph OURS["Our source"]
        ri2["Tetrahedralized organ nodes<br/>GLB local frame, mm → m"]
        l02["Edge lengths in the GLB pose<br/>(the GLB pose IS the rest pose)"]
        Mi2["ρ ≈ 1050 kg/m³ × tetrahedron volume<br/>¼ to each node"]
        bi2["b_i = c · M_i<br/>(same damping ratio at any resolution)"]
        K2["Per organ: fit to Fig. 5 / FEBio<br/>using OUR mesh spacing and probe"]
        Fext2["Fingertip penalty forces<br/>+ bladder pressure<br/>(+ gravity optional)"]
        BC2["Anatomical attachments<br/>per organ (§13)"]
        Pr2["Picked point + surface normal<br/>(any direction)"]
        Sc2["Display only: gauge / vibration gain"]
    end
    ri --> ri2
    l0 --> l02
    Mi --> Mi2
    bi --> bi2
    K --> K2
    Fext --> Fext2
    BCp --> BC2
    Pr --> Pr2
    Sc --> Sc2
```

Notes on the less obvious rows:

- **Rest pose = GLB pose.** The model shows organs in their natural shape, so initial edge lengths are rest lengths and the simulation starts at equilibrium. If you add gravity, the organs will sag unless they also have support springs (§13). The paper ignored gravity on the tissue, and **v1 can too**.
- **Mass** barely affects quasi-static palpation, but it sets the stable time step. Measured volumes give: kidney ≈ 18 mL ≈ 19 g each, bladder (as modelled) ≈ 12.5 mL ≈ 13 g, intestine tubes ≈ 64.5 mL.
- **Damping:** making `b` proportional to node mass keeps the behaviour the same when you refine the mesh. Tune `c` once, as the paper did: the highest value that doesn't feel "sluggish".
- **The paper's parameters are not pure material constants.** They were tuned on a 10 mm mesh, with one node dragged and an output scaling factor. **Tune K1, K2 and Δlc directly on our organ meshes, with the contact model you use in the app** (see 12.5).

### 12.4 The model's coordinate frame (measured)

The GLB root node (`Sketchfab_model`) has a matrix that maps local X → world Z, local Y → world X and local Z → world Y (up). In the organ meshes' **local frame**:

```mermaid
flowchart LR
    subgraph LOCAL["Organ-mesh local frame (mm)"]
        Z["+Z = dorsal (up, towards the spine)<br/>kidneys z ≈ 215–218, ventral skin z ≈ 128"]
        Y["+Y = caudal (towards the tail)<br/>liver/stomach y ≈ 165–258, bladder y ≈ 337–383"]
        X["±X = left / right<br/>kidneys at x ≈ +35 and x ≈ −26"]
    end
    LOCAL --> USE["Uses in the simulation"]
    USE --> U1["Anchors: kidney nodes facing +Z"]
    USE --> U2["Gravity, if enabled: −Z"]
    USE --> U3["Typical palpation: from ventral (−Z) and lateral (±X)"]
```

Keep all physics in this frame (§6). The anatomical rules in §13 then become simple coordinate tests.

### 12.5 Getting parameters for each organ

```mermaid
flowchart TD
    A["1. Load the organ mesh<br/>with its anchors (§13)"] --> B["2. Press with a small probe<br/>(radius ≈ 1 mm, like the paper's 1.9 mm probe)"]
    B --> C["3. Tune K1, K2, Δlc until the force<br/>is in the range of the Fig. 5 curve (12.2)"]
    C --> D{"Stable at max depth?"}
    D -->|no| E["Lower stiffness, raise damping, or smaller dt<br/>(implicit / XPBD if needed)"] --> B
    D -->|yes| F["4. Swap to the fingertip (radius 5–7 mm)<br/>same parameters; expect ~5–8× more force"]
    F --> G["5. Optional: compare with an FEBio curve<br/>on the same organ"]
    G --> H["6. Professor fine-tunes with sliders"]
```

Starting points per organ: **kidney → the paper's kidney curve** (the one tissue we have data for). **Intestine → softer than kidney** (no data; tune by feel). **Bladder → wall uses the kidney/liver range, and stiffness when full comes from pressure (§13.2)**. The heart curve is the stiffest case, so use it as a **stability stress test** for dt.

### 12.6 Mesh resolution and time step for these organs

| Organ (measured) | Size (mm) | Target node spacing | Approx. physics size |
|---|---|---|---|
| Kidney (each) | 43 × 41 × 29, 18.6 mL | 3–4 mm (≥ 7 nodes across the thinnest axis) | ~500–1,500 nodes |
| Bladder | 33 × 46 × 60, 12.5 mL, 3,375 mm² | ~3 mm on the surface | ~400–500 surface nodes |
| Intestines (envelope) | 66 × 132 × 88 | 5 mm | ~500–1,000 nodes |
| Abdominal skin patch | ventral half, caudal to the ribs | 4–5 mm | ~1–1.5k nodes |

Explicit time-step limit, computed at load time from the actual parameters:

```ts
// worst-case stiffness per spring = slope of eq. 1 in the linear branch
const kMax = l0 * (k1 + 3 * k2 * (epsC * l0) ** 2);       // per spring (N/m)
// for each node: sum kMax of its springs; take the min of mass/sum
const dtStable = 0.3 * Math.sqrt(minOverNodes(mass / sumKOfNodeSprings));
const DT = Math.min(0.0005, dtStable);
```

If `dtStable` gets so small that one frame needs more than ~200 substeps, switch `step()` to implicit Euler or XPBD (§4). Don't stiffen the springs past what is stable; scale the displayed force, as the paper did.

### 12.7 Probe depth limits

The paper limited contact to 15 mm on **bulk samples**. Our organs are thin (a kidney is 29 mm on its smallest axis), so cap the depth per organ at about **30% of its thickness under the probe** (≈ 8–10 mm for the kidney). This keeps strains in the range the curves describe and avoids inverted tetrahedra.

---

## 13. Modelling each organ differently

Every organ uses the same core (nodes, springs from eq. 1, the integrator from eq. 2). What changes per organ is **the mesh type, what is fixed, the extra forces, and the parameters**.

```mermaid
flowchart TD
    O{"What kind of structure?"} -->|"Solid parenchyma"| K["KIDNEY<br/>volumetric tetrahedra<br/>eq. 1 + eq. 2 as in the paper"]
    O -->|"Hollow, fluid-filled"| B["BLADDER<br/>surface membrane + volume/pressure<br/>wall pre-stretch from fullness"]
    O -->|"Mobile tube bundle"| I["INTESTINES<br/>soft lumped volume (envelope)<br/>support springs instead of fixed nodes"]
    O -->|"Bone + cartilage"| R["RIB CAGE<br/>rigid + one compliant spring<br/>(model missing from GLB)"]
    O -->|"Thin layer on top"| S["SKIN / ABDOMINAL WALL<br/>triangle membrane<br/>transmits the probe to the organs"]
    O -->|"Not palpation targets"| X["LIVER, STOMACH, PANCREAS, VESSELS<br/>static render only<br/>optional rigid obstacles"]
```

### Summary table

| Organ | What the GLB gives (measured) | Physics mesh | Fixed / supported | Extra forces | Parameters |
|---|---|---|---|---|---|
| **Kidneys** | 4 closed shells: 2 outer (≈18 mL each) + 2 inward-facing inner surfaces (negative volume) | Tetrahedralize the **outer shell only**, one body per kidney | Dorsal nodes (outward normal · +Z > 0.5) fixed; optional weak support springs elsewhere | Probe | Paper's kidney curve; optional softer region inside the inner shell |
| **Bladder** | 1 surface, 12.5 mL, **one opening at the caudal-dorsal end (neck)** | Close the opening, decimate to a ~3 mm surface (no tetrahedra) | Nodes within ~5 mm of the neck fixed + weak support springs (ligaments) | Probe + **volume pressure** | Wall springs from eq. 1 with **pre-stretch from the fullness slider** |
| **Intestines** | 1 closed surface of packed loops, 64.5 mL, 35,079 mm² | **Coarse envelope** (5 mm voxel remesh / alpha-wrap) → tetrahedra; tubes embedded for render | **No fixed nodes**: weak support springs to rest positions (mesentery) | Probe | Softest (below kidney), low support stiffness so it moves aside |
| **Rib cage** | **Not in this GLB** | Rigid body (from another model) | Rigid, one compliant spring to the body | Probe contact (penalty) | One stiffness value |
| **Skin / abdominal wall** | Closed shell ≈1.5 mm thick over the whole torso (volume/area ratio) | Outer **ventral-abdominal patch** only, ~4–5 mm triangle membrane | Patch edges fixed (dorsal line, last ribs, pelvis) | Probe on top, **contact with the organs below** | Stretch + bending springs, soft |
| Liver, stomach, pancreas, vessels | Present, very dense | None | — | — | Render only |

### 13.1 Kidneys: solid, the paper's model applied as-is

```mermaid
flowchart LR
    G["GLB kidneys<br/>4 shells"] --> SPLIT{"Signed volume"}
    SPLIT -->|"> 0 (outer)"| OUT["Outer shell<br/>43×41×29 mm"]
    SPLIT -->|"< 0 (inner surface)"| IN["Inner surface<br/>render only, embedded"]
    OUT --> TET["Tetrahedralize<br/>3–4 mm"]
    TET --> ANC["Fix dorsal nodes<br/>n · (+Z) > 0.5"]
    TET --> REG["Optional: tetrahedra inside the inner surface<br/>→ softer K1 (medulla)"]
    ANC --> SIM["eq. 1 + eq. 2<br/>paper's kidney curve"]
    REG --> SIM
```

```ts
// anchors: dorsal surface nodes (retroperitoneal attachment)
for (const k of body.surfaceNodes)
  if (nodeNormal(k)[2] > 0.5) body.invMass[k] = 0;
// optional heterogeneity: per-spring parameters instead of one global set
springK1[s] = insideInnerShell(midpoint(s)) ? K1_MEDULLA : K1_CORTEX;
```

This is the closest match to the paper: a solid block of tissue on a fixed base. In the cat, the "base" is the dorsal body wall.

### 13.2 Bladder: hollow organ, stiffer when full

The requirement is "**greater resistance when full**". Physically, a full bladder is stiff because (1) urine is nearly incompressible, so pressing one side must stretch the wall elsewhere, and (2) the stretched wall works in the **stiff linear branch of eq. 1**. An empty bladder has a slack wall in the soft cubic branch. The paper's spring therefore models the wall, and a volume term models the urine:

```mermaid
flowchart TD
    F["Fullness slider f ∈ [0, 1]"] --> VT["Target volume<br/>V_t = V_empty + f · (V_full − V_empty)"]
    F --> PS["Wall pre-stretch<br/>λ = (V_t / V_empty)^(1/3)"]
    PS --> L0["Wall spring rest length<br/>l0 = current edge length / λ<br/>→ full = high strain = linear stiff branch"]
    VT --> SH["Initial shape<br/>scale GLB bladder about its centroid by (V_t / 12.5 mL)^(1/3)"]
    VT --> PV["Volume pressure each substep<br/>P = kV · (V_t − V) / V_t"]
    PV --> FF["Per triangle: f = P · area · n / 3 to each vertex"]
    L0 --> STEP["Same step(): eq. 1 on the wall edges"]
    FF --> STEP
    SH --> STEP
    NECK["Neck nodes (around the opening)<br/>fixed"] --> STEP
```

```ts
const V_EMPTY = 2e-6, V_FULL = 15e-6;            // m³; the GLB bladder is 12.5 mL
function setFullness(f: number) {
  const Vt = V_EMPTY + f * (V_FULL - V_EMPTY);
  scaleRestShapeAboutCentroid(bladder, Math.cbrt(Vt / 12.5e-6));
  const lambda = Math.cbrt(Vt / V_EMPTY);
  for (let s = 0; s < bladder.rest.length; s++) bladder.rest[s] = edgeLength(s) / lambda;
  bladder.targetVolume = Vt;
}
```

The volumes are placeholders; ask the vet professor for realistic empty and full values for a cat. Because the display mesh is embedded in the physics mesh, the bladder also **looks** bigger or smaller with the slider.

### 13.3 Intestines: soft and mobile, not fixed

The intestine surface is 35,000 mm² for 64.5 mL. That is thin tubes packed together, which a coarse mesh can't resolve loop by loop. The meeting notes also say small and large intestine are "hard to tell apart" and "less relevant". So **simulate the bundle as one soft blob** and let the detailed tubes follow it:

```mermaid
flowchart LR
    T["Intestine surface<br/>packed loops, 0.5 mm edges"] --> ENV["Envelope<br/>voxel remesh / alpha-wrap at 5 mm"]
    ENV --> TET["Tetrahedralize"]
    TET --> EMB["Embed the original tubes<br/>(render follows the blob)"]
    TET --> SUP["Every node: weak spring to its rest position<br/>(mesentery) — NO fixed nodes"]
    SUP --> SIM["eq. 1 with LOW K1, K2<br/>→ it slides away and squashes when pressed"]
```

```ts
// support springs replace fixed nodes: F = -kSupport · (x - xRest)
for (let i = 0; i < 3 * n; i++) f[i] -= K_SUPPORT * (x[i] - xRest[i]);
```

The characteristic feel, "mobile and soft", comes from `K_SUPPORT` (how easily it shifts) plus low K1/K2 (how easily it squashes).

### 13.4 Rib cage: rigid with a little give

Bone doesn't deform noticeably under palpation, so don't use mass-spring here:

```mermaid
flowchart LR
    M["Rib cage mesh<br/>(get from another model: not in this GLB)"] --> RB["One rigid body"]
    RB --> SP["One stiff linear spring + damper<br/>to its rest pose (costal cartilage / thorax)"]
    P["Probe contact<br/>penalty on the rib surface"] --> RB
    RB --> FB["Reaction force: high and nearly linear<br/>(clearly 'hard' vs abdomen)"]
```

Its role in palpation is mostly as a **landmark and boundary**: the kidneys and liver sit just caudal to the last ribs.

### 13.5 Skin / abdominal wall: the layer you actually touch

In a real exam the fingers press **the abdominal wall**, and it pushes the organs. The GLB skin is a thin closed shell over the whole torso, so use only its outer, ventral-abdominal part:

```mermaid
flowchart TD
    SK["GLB skin<br/>closed ~1.5 mm shell, whole torso"] --> PATCH["Keep outer surface,<br/>ventral abdomen between last ribs and pelvis"]
    PATCH --> MEM["Triangle membrane ~4–5 mm<br/>stretch springs (edges) + bending springs (across edges)"]
    MEM --> EDGE["Fix the patch border<br/>(dorsal line, ribs, pelvis)"]
    PROBE["Fingertip"] -->|"penalty contact"| MEM
    MEM -->|"node-vs-organ-surface contact<br/>(penalty, both directions)"| ORG["Kidney / bladder / intestine<br/>surface nodes"]
    ORG --> FORCE["Organ resists → pushes skin back → probe feels it"]
```

The force path while palpating through the skin:

```mermaid
sequenceDiagram
    participant P as Fingertip
    participant S as Skin membrane
    participant O as Organ (e.g. bladder)
    P->>S: penalty force (probe presses skin)
    S->>S: membrane stretches (soft)
    S->>O: skin nodes contact organ surface
    O->>O: organ deforms (eq. 1 + pressure)
    O-->>S: contact reaction
    S-->>P: total reaction = skin + organ
    Note over P: feels "soft wall, then a firm round<br/>structure" = bladder palpation
```

**Fallback** if the layered contact is unstable or too slow: the probe acts on the organ directly, and the skin only deforms visually around the fingertip (no skin physics).

### 13.6 Organ–organ interaction

v1: organs are **independent bodies**. Only the skin touches several of them, which is enough to feel each organ separately. Later: add the same node-vs-surface penalty between neighbouring organs (intestines ↔ bladder are the most visible pair).

### 13.7 Parameter sets in code

```ts
const ORGANS = {
  kidney:    { mesh: 'tet',      k1: K1_KIDNEY,  k2: K2_KIDNEY,  epsC: EPS_KIDNEY, anchor: 'dorsal',  support: 0 },
  bladder:   { mesh: 'membrane', k1: K1_WALL,    k2: K2_WALL,    epsC: EPS_WALL,   anchor: 'neck',    support: K_LIG, pressure: true },
  intestine: { mesh: 'tet',      k1: K1_INTEST,  k2: K2_INTEST,  epsC: EPS_INTEST, anchor: 'none',    support: K_MESENTERY },
  skin:      { mesh: 'membrane', k1: K1_SKIN,    k2: K2_SKIN,    epsC: EPS_SKIN,   anchor: 'border',  support: 0, bending: K_BEND },
  ribcage:   { mesh: 'rigid',    stiffness: K_THORAX },
} as const;   // all values come from the calibration in §12.5
```
