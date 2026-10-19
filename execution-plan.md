# Execution Plan: Cat Anatomy Palpation Simulator

High-level sequence to ship the project (Babylon.js + TypeScript, computer screen, no haptic device).

## Sequence

```mermaid
flowchart TD
    START(["Start"]) --> P1

    subgraph P1["Phase 1: Foundations"]
        A1["Project setup<br/>Vite + TS + Babylon"]
        A2["Prepare 3D model<br/>one light mesh per organ"]
        A3["Scene + viewing modes<br/>opaque / translucent / hidden"]
        B1["Spring + motion equations<br/>(paper eq. 1 and 2)<br/>+ unit tests"]
        A1 --> A2 --> A3
        A1 --> B1
    end

    P1 --> G1{"Milestone 1<br/>Organs on screen +<br/>physics code ready"}
    G1 --> P2

    subgraph P2["Phase 2: First deformable organ"]
        C1["Kidney physics mesh<br/>(tetrahedra)"]
        C2["Visible kidney follows physics"]
        C3["Fingertip: click + drag to press<br/>force shown on screen"]
        C4["Tune kidney stiffness<br/>start from paper's kidney curve"]
        C1 --> C2 --> C3 --> C4
    end

    P2 --> G2{"Milestone 2<br/>Press the kidney<br/>and feel resistance"}
    G2 --> P3

    subgraph P3["Phase 3: Complete the abdomen"]
        D1["Bladder<br/>wall + urine volume<br/>fullness slider"]
        D2["Intestines<br/>soft, mobile blob"]
        D3["Feedback<br/>color map, gauge,<br/>gamepad + vibration"]
        D4["Skin layer<br/>palpate through the belly"]
        D5["Rib cage<br/>rigid, from another model"]
        D1 --> D4
        D2 --> D4
    end

    P3 --> G3{"Milestone 3<br/>Full palpation<br/>experience"}
    G3 --> P4

    subgraph P4["Phase 4: Teaching + validation"]
        E1["Professor mode<br/>mouse highlights + markers<br/>while student uses gamepad"]
        E2["Calibrate stiffness<br/>(paper curves / FEBio / professor)"]
        E3["Session with vet students<br/>+ professor"]
        E4["Adjust from feedback"]
        E1 --> E3
        E2 --> E3
        E3 --> E4
    end

    P4 --> SHIP(["Ship: publish as website"])
```

## Who can work in parallel

```mermaid
flowchart TB
    subgraph T1["Track: Visuals & UI"]
        V1["3D model prep"] --> V2["Scene + modes"] --> V3["Feedback UI"] --> V4["Professor mode"]
    end
    subgraph T2["Track: Physics"]
        F1["Equations"] --> F3["Kidney"] --> F4["Bladder + intestines"] --> F5["Skin layer"]
    end
    subgraph T3["Track: Assets & calibration"]
        S1["Organ physics meshes<br/>(Python)"] --> S2["Find rib cage model"] --> S3["Parameter fitting"] --> S4["User test session"]
    end
    V2 -. "scene ready" .-> F3
    F3 -. "working kidney" .-> S3
    S1 -. "meshes" .-> F3
    F3 -. "force values" .-> V3
```

## Phases at a glance

| Phase | Goal | Done when | Show the orientadora? |
|---|---|---|---|
| 1. Foundations | Organs on screen; physics code written | Translucent viewing works, and the spring/motion code passes its unit tests | Yes: visuals |
| 2. First deformable organ | One organ you can press, with plausible stiffness | The kidney dents under the mouse, stays stable, and its force is in the range of the paper's kidney curve | Yes: first real demo |
| 3. Complete the abdomen | Bladder, intestines, skin, ribs, feedback | You can palpate through the belly and tell full from empty bladder | Optional |
| 4. Teaching + validation | Professor mode, realistic stiffness, user feedback | Vet students test it from a link and rate it | Yes: final review |

## Fallbacks (if a step gets stuck)

| Risk | Fallback |
|---|---|
| Physics unstable at the needed stiffness | Switch the integrator (implicit Euler or XPBD); scale the displayed force instead |
| Pressing through the skin is unstable or slow | Press organs directly; skin only deforms visually |
| No rib cage model found | Simplified rib cage built by hand, or ship without it and flag it |
| No realistic tissue data for the cat | Start from the paper's goat kidney curve; let the professor tune with sliders |
