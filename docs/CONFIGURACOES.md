# Guia das configurações

O que cada opção do simulador faz, em linguagem de quem usa: alunos, professores e quem for calibrar o modelo. No fim há um mapa para desenvolvedores: onde cada controle vive no código e como acrescentar um novo.

Para rodar o simulador, veja o [README](../README.md). Para entender o código, veja [ARQUITETURA.md](ARQUITETURA.md).

---

## Sumário

1. [Como o modelo funciona, em um minuto](#1-como-o-modelo-funciona-em-um-minuto)
2. [Na tela](#2-na-tela): barra do topo e mão
3. [Configurações](#3-configurações-a-engrenagem): cenário, mão e exibição
4. [Avançado](#4-avançado): calibração do modelo
5. [Voltar ao padrão, salvar e compartilhar](#5-voltar-ao-padrão-salvar-e-compartilhar)
6. [Para desenvolvedores](#6-para-desenvolvedores)

---

## 1. Como o modelo funciona, em um minuto

- **O abdômen é uma malha de pontos ligados por molas.** Quando o dedo empurra a superfície, as molas se esticam ou se comprimem e devolvem força. O modelo das molas vem do artigo de Basafa, Sefati e Okamura (IEEE EMBS 2011): elas ficam mais duras à medida que são deformadas, como o tecido real.
- **Há quatro tecidos, cada um com a sua calibração:** pele, preenchimento (o "recheio" do abdômen entre os órgãos), rins e bexiga.
- **Só a pele, os rins e a bexiga são palpáveis.** Fígado, estômago, intestinos e pâncreas aparecem para dar contexto anatômico, mas não têm física.
- **O dedo virtual é uma pequena esfera.** Ela segue a ponta do seu indicador, rastreado pela webcam (MediaPipe). A pelagem do gato acompanha a deformação da pele.

---

## 2. Na tela

### Barra do topo

| Controle | O que faz |
|---|---|
| **Gato** | O gato como na consulta: pelagem por fora, órgãos escondidos sob a pele. É a visão para treinar o tato. |
| **Raio-X** | O gato vira um vidro azulado com o contorno realçado, e os órgãos aparecem por dentro, opacos e com as cores reais. Serve para conferir onde está o órgão que você procura. |
| Ícone **?** | Abre o cartão **Como usar**: como mover o dedo, apertar, recentrar, girar a vista, usar o Raio-X e as configurações. Clique de novo, em **Continuar** ou **Esc** para fechar. |
| Ícone de câmera | Abre uma janela pequena com a imagem da webcam e o esqueleto da mão detectado. Use quando a mão não for reconhecida. |
| Ícone de engrenagem | Abre as [Configurações](#3-configurações-a-engrenagem). **Esc** fecha. |

### Mão (canto inferior esquerdo)

- **Indicador de situação:**
  - verde: mão detectada;
  - amarelo piscando: câmera ligada, mas nenhuma mão na imagem;
  - laranja: câmera bloqueada ou com erro. Clique no indicador para abrir a câmera.
- **Recentrar mão** (tecla **R**): coloca o dedo virtual logo à frente da pele do gato, na posição atual da sua mão. Use sempre que o dedo "fugir" ou depois de mudar de posição na cadeira.
- **Primeiros passos:** na abertura, um cartão com três passos (permitir a câmera, mostrar a mão, **Começar**) marca ✓ sozinho. Se a câmera falhar, ele mostra o motivo e um botão **Tentar de novo**. **Explorar sem a mão** fecha o cartão para só olhar o modelo.
- **Como usar:** ao clicar em **Começar**, os primeiros passos dão lugar às instruções de uso, com o botão **Continuar**. Elas podem ser revistas a qualquer momento pelo **?** no canto superior direito.

### Durante a palpação

A tela não mostra o nome do órgão tocado nem a força aplicada: a intenção é treinar o tato, não ler uma resposta. Para conferir onde está um órgão, use o **Raio-X**.

---

## 3. Configurações (a engrenagem)

O painel abre por cima da cena e começa fechado. Em cima ficam as opções do dia a dia; a calibração do modelo fica recolhida em [Avançado](#4-avançado).

### Cenário: bexiga

| Opção | Enchimento | Como fica à palpação |
|---|---|---|
| **Vazia** | 10% | Flácida e difícil de encontrar |
| **Média** (padrão) | 70% | Perceptível, com resistência moderada |
| **Cheia** | 100% | Mais estufada, firme e fácil de encontrar |

O enchimento controla duas coisas: a força da urina empurrando as paredes para fora e o quanto a urina resiste a ser comprimida (ver [Bexiga](#só-na-aba-bexiga)).

### Mão: sensibilidade do movimento

| Controle | Padrão | Faixa | Efeito |
|---|---|---|---|
| **Sensibilidade do movimento** | × 1,00 | × 0,25 a × 4 | Quanto o dedo virtual anda para cada movimento da sua mão, inclusive em direção à tela. Aumente se precisar mover muito a mão; diminua para movimentos finos e precisos. |

### Exibição

| Opção | Padrão | O que mostra |
|---|---|---|
| **Consultório ao fundo** | ligada | A mesa, o piso e os armários do consultório. Desligada, o gato fica sozinho sobre um fundo escuro, sem distrações (bom para projetar em aula), e a câmera gira livremente, inclusive para olhar o gato por baixo; com o consultório, ela não desce abaixo do tampo da mesa. |
| **Pele quadriculada (mostra o esticamento)** | desligada | Troca a pelagem por um xadrez: os quadrados se esticam e se comprimem com a pele, o que deixa a deformação bem visível. Útil para explicar o modelo e para depuração. |
| **Cores de deformação nos órgãos** | ligada | Pinta os órgãos conforme o quanto estão deformados: cor natural em repouso, amarelo no meio do caminho e vermelho a partir de 25% de deformação. |

### Botões no fim do painel

- **Reiniciar deformação:** devolve os tecidos ao repouso, sem mudar nenhuma configuração.
- **Restaurar padrões:** volta tudo ao original, depois de confirmar: cenário, sensibilidade, exibição, visualização e toda a calibração do Avançado.

---

## 4. Avançado

Para calibrar o modelo, normalmente com um professor de veterinária ajustando "pelo tato". Todo controle fora do padrão mostra **•** ao lado do nome e **↺** ao lado do valor; o **↺** volta aquele controle ao padrão. A seção fica lembrada como aberta ou fechada.

### 4.1 Calibração do tecido

Há uma aba para cada tecido (**Rins**, **Bexiga**, **Preenchimento**, **Pele**) com os mesmos cinco controles. A aba Bexiga tem mais quatro.

| Controle | O que significa | Aumentar | Diminuir | Faixa |
|---|---|---|---|---|
| **Rigidez (K1)** | A resistência geral ao toque. É o controle principal: escala a curva força × deformação inteira, das molas e da resistência a mudar de volume. | Tecido mais duro: mais força para afundar o mesmo tanto | Tecido mais macio | 0,3 a 200 kPa |
| **Não linearidade (β)** | Quanto o tecido endurece à medida que é apertado (o termo cúbico do modelo). Com 0 a mola é linear. | Toque leve macio e aperto profundo bem mais firme | Resposta mais uniforme do início ao fim | 0 a 10 |
| **Deformação crítica** | O ponto a partir do qual o endurecimento para de crescer e a resposta fica linear. | O endurecimento continua até deformações maiores | A curva "estabiliza" mais cedo | 5% a 60% |
| **Amortecimento** | O "atrito interno" do tecido: quanto ele resiste a se mover rápido. | Resposta mais viscosa e lenta para acomodar | Responde rápido, pode oscilar um pouco | 0,02 a 1 |
| **Fixação** | Quanto o órgão resiste a sair do lugar como um todo: ligamentos e vísceras vizinhas, representados por molas fracas que puxam cada ponto para a posição de repouso. | O órgão fica no lugar e o dedo o afunda | O órgão "escorrega" para longe do dedo | 0,01 a 30 kPa |

**Valores padrão:**

| Tecido | Rigidez (K1) | Não linearidade | Deformação crítica | Amortecimento | Fixação |
|---|---|---|---|---|---|
| Rins | 5 kPa | 2 | 25% | 0,10 | 0,2 kPa |
| Bexiga | 3 kPa | 2 | 25% | 0,10 | 3 kPa |
| Preenchimento | 1,5 kPa | 2 | 25% | 0,10 | 0,4 kPa |
| Pele | 3,5 kPa | 2 | 25% | 0,10 | 0,25 kPa |

A rigidez da **pele** também define o quanto o dedo é "barrado" pela superfície (a força de contato). Pele muito macia deixa o dedo entrar fácil demais.

#### Só na aba Bexiga

| Controle | O que significa | Padrão | Faixa |
|---|---|---|---|
| **Enchimento** | A fração da força máxima da urina que está agindo. É o mesmo controle do [Cenário](#cenário-bexiga): Vazia = 10%, Média = 70%, Cheia = 100%. Não muda o tamanho de repouso da bexiga; ela estufa porque a urina empurra as paredes. | 70% | 0% a 100% |
| **Pressão da urina** | O quanto a urina resiste a ser comprimida (incompressibilidade). O valor efetivo é pressão × enchimento^1,5, então pesa muito mais com a bexiga cheia. | 60 kPa | 1 a 1000 kPa |
| **Força máxima da urina** | A força total da urina empurrando as paredes para fora, com a bexiga cheia. A força em cada momento é enchimento × este valor. | 2 N | 0 a 20 N |
| **Limite da uretra (Y)** | Um plano horizontal perto do colo da bexiga. A parte da bexiga acima dele, na direção da uretra, não recebe a força nem a pressão da urina, para o colo não inflar como um balão. | +8 mm | −30 a +30 mm |

#### Botões da calibração

- **Padrão desta aba:** volta só o tecido da aba aberta ao padrão.
- **Exportar JSON / Importar JSON:** salva ou carrega a calibração inteira num arquivo (tecidos, dedo e região de atualização), para levar um ajuste a outro computador ou compartilhá-lo com o grupo.

#### Referência de calibração (valores padrão)

Força medida com um dedo de 6 mm afundando 8 mm:

| Órgão | Força |
|---|---|
| Rim | ≈ 1,6 N |
| Bexiga vazia | ≈ 0,3 N |
| Bexiga padrão (70%) | ≈ 1,2 N |
| Bexiga cheia | ≈ 1,8 N |

O rim foi ajustado para a faixa da curva de rim do artigo (≈ 0,24 N a 8 mm com uma sonda de 1,9 mm), corrigida pela área de contato maior do dedo. A partir daí, o ajuste fino é pelo tato.

### 4.2 Dedo virtual e filtros

#### O dedo

| Controle | Padrão | Faixa | Efeito |
|---|---|---|---|
| **Raio do dedo** | 6 mm | 3 a 10 mm | O tamanho da esfera que empurra o tecido (a área de contato). Maior: a força se espalha, o toque fica menos pontual e é preciso mais força para afundar. Na tela, a esfera nunca aparece com menos de 12 mm, para ficar visível. |

#### Os filtros de movimento

A posição da mão vinda da webcam treme um pouco de um quadro para o outro. Os filtros alisam esse tremor sem deixar o movimento atrasado. São filtros 1€ ("one euro", Casiez, Roussel e Vogel, CHI 2012): com a mão parada eles suavizam bastante, e quando a mão anda eles se abrem para acompanhar.

Há dois conjuntos iguais: um para a **ponta do dedo**, que define onde você aperta, e outro para a **luva**, a mão 3D desenhada. A luva usa valores mais baixos porque basta que ela pareça estável; a ponta precisa responder rápido.

| Controle | Ponta do dedo | Luva | Faixa | Efeito |
|---|---|---|---|---|
| **Corte em repouso** | 1 Hz | 0,35 Hz | 0,1 a 10 Hz (luva: 0,05 a 10) | Suavização com a mão parada. Mais baixo: mais estável, mas um movimento lento demora a aparecer. Mais alto: reage a qualquer tremor. |
| **Resposta** | 8 | 2 | 0 a 30 | O quanto o filtro se abre quando a mão anda. Alto: acompanha movimentos rápidos sem atraso. Baixo: o gesto inteiro sai suave, mas atrasado. |
| **Corte da velocidade** | 1 Hz | 1 Hz | 0,1 a 10 Hz | Suavização da estimativa de velocidade que o filtro usa. Quase nunca precisa mudar. |

Para ajustar, os autores do filtro recomendam: zerar a resposta, baixar o corte em repouso até a mão parada não tremer e depois subir a resposta até sumir o atraso nos movimentos rápidos.

#### Região simulada em volta do dedo

Para o simulador rodar em tempo real, a física só calcula os pontos dentro de um cilindro em volta do dedo; o resto do abdômen fica congelado até ser tocado.

| Controle | Padrão | Faixa | Efeito |
|---|---|---|---|
| **Raio do cilindro** | 40 mm | 0 a 80 mm | A largura da região simulada em volta do dedo. Menor: mais rápido, mas a deformação pode parecer "cortada" na borda. **0 = simula o volume inteiro** (mais lento). |
| **Altura do cilindro** | 50 mm | 0 a 120 mm | O quanto a região se estende para dentro do tecido, na direção do aperto. Precisa alcançar os órgãos que você quer sentir. **0 = volume inteiro.** |

Com **Mostrar nós da física** ligado (em [Desempenho e depuração](#45-desempenho-e-depuração)), os pontos simulados aparecem em azul-claro e os congelados em laranja.

### 4.3 Região de atualização

Uma caixa, em coordenadas do modelo em repouso, que restringe a simulação a um pedaço do abdômen. Tudo fora dela fica parado na forma original. Serve para depurar e para ganhar desempenho em computadores fracos.

| Controle | O que limita |
|---|---|
| **Mínimo X / Máximo X** | Da cabeça (X menor) para a cauda (X maior) |
| **Mínimo Y / Máximo Y** | Da barriga (Y menor) para o dorso (Y maior) |
| **Mínimo Z / Máximo Z** | Do lado direito (Z menor) para o lado esquerdo do gato (Z maior) |

Os valores são em milímetros. O padrão é o volume inteiro; o botão **Volume inteiro** volta a ele. **Mostrar planos da região** desenha a caixa na cena, e os pontos fora dela aparecem em azul-escuro na nuvem de nós.

### 4.4 Visibilidade por órgão

Ajuste fino da visualização, órgão por órgão: **Opaco**, **Translúcido** (no gato, **Raio-X**) ou **Oculto**. Os grupos são Gato, Rins, Bexiga, Pele, Fígado, Estômago, Intestinos e Pâncreas.

Por padrão, todos os órgãos ficam **opacos**, exceto a **Pele**: ela é a pele anatômica do modelo de órgãos e fica oculta porque a pelagem do gato já faz esse papel; o dedo aperta o gato visível. Para ver os rins e a bexiga através das outras vísceras, deixe fígado, estômago, intestinos e pâncreas translúcidos ou ocultos. Mexer em qualquer órgão aqui torna a visualização "personalizada", e nenhum botão da barra do topo fica marcado.

### 4.5 Desempenho e depuração

| Opção | Padrão | O que faz |
|---|---|---|
| **Transparência correta (mais pesada)** | ligada | Desenha as superfícies translúcidas na ordem certa (Raio-X, órgãos translúcidos). Pesa na placa de vídeo; desligue em computadores fracos, aceitando alguns erros de sobreposição nas partes translúcidas. |
| **Mostrar nós da física** | desligada | Mostra os pontos da simulação: azul-claro = simulado agora, laranja = congelado, azul-escuro = fora da região de atualização. |
| **Mostrar planos da região** | desligada | Desenha a caixa da [Região de atualização](#43-região-de-atualização). |

A linha de estatísticas mostra quantos pontos estão sendo simulados, o número de molas, os passos de física por quadro e os quadros por segundo.

---

## 5. Voltar ao padrão, salvar e compartilhar

| Ação | Alcance |
|---|---|
| **↺** ao lado de um valor | Só aquele controle |
| **Padrão desta aba** (Calibração do tecido) | Um tecido |
| **Volume inteiro** (Região de atualização) | A caixa da região |
| **Restaurar padrões** | Tudo: calibração, cenário, sensibilidade, exibição e visualização |
| **Reiniciar deformação** | Nenhuma configuração; só devolve os tecidos ao repouso |

**O que fica salvo:** tudo fica salvo no próprio navegador e volta na próxima visita.
- **A calibração** (tecidos, dedo e região), na chave `palpacao-felina.calibracao.v1`.
- **As preferências da interface** (visualização, opções de exibição e se o Avançado está aberto), em `palpacao-felina.interface.v2`.

Cada navegador e cada computador tem o seu. Para levar uma calibração adiante, use **Exportar JSON** e **Importar JSON**; as preferências da interface não vão no arquivo.

---

## 6. Para desenvolvedores

### Onde cada coisa vive

| O quê | Onde |
|---|---|
| Valores padrão dos tecidos e da bexiga | `src/physics/params.ts` (`DEFAULT_KIDNEY`, `DEFAULT_BLADDER`, `DEFAULT_FILL`, `DEFAULT_SKIN`) |
| Padrões do dedo e dos filtros; salvar, exportar e importar | `src/app/calibration.ts` (`defaultCalibration`, `ProbeParams`) |
| Os controles do painel (nome, faixa, escala, texto de ajuda) | `src/ui/panel.ts` (`TISSUE_SLIDERS`, `BLADDER_SLIDERS`, `SENSITIVITY`, `PROBE_SLIDERS`) |
| Predefinições (Gato / Raio-X, bexiga), opções de exibição e preferências da interface | `src/ui/presets.ts` |
| Barra do topo, mão, primeiros passos, Como usar, câmera | `src/ui/shell.ts` e `index.html` |
| Como cada mudança chega à física e à cena | `src/main.ts` (`onCalibration`, `onToggle`, `applyViewMode`) |
| A mola não linear (eq. 1 do artigo) | `src/physics/springForce.ts` |
| Fixação e amortecimento por ponto | `src/physics/softBody.ts` (`derive`) |

### Como acrescentar um controle

1. **Parâmetro novo de tecido ou do dedo:** acrescente o campo em `TissueParams` (`params.ts`) ou em `ProbeParams` (`calibration.ts`), com o valor padrão. O `sanitize` já completa calibrações antigas salvas sem o campo.
2. **O controle no painel:** um item em uma das listas de `panel.ts`, com `key` igual ao nome do campo, rótulo, faixa (`min`/`max`, `log: true` para faixas grandes) e uma `hint` curta. O **↺** e o **•** aparecem sozinhos.
3. **Aplicar a mudança:** trate o novo campo em `onCalibration` em `main.ts`.
4. **Opção de exibição (liga/desliga):** acrescente o nome em `ToggleName` e `TOGGLE_DEFAULTS` (`presets.ts`), crie a caixa com `this.toggle(...)` em `panel.ts` e trate em `onToggle` em `main.ts`.
5. **Atualize este guia.** Ele é o manual de quem usa.

Regra de bolso para onde pôr um controle novo:
- **Configurações:** o que um aluno ou professor muda numa aula.
- **Avançado:** o que muda o modelo.
- **Avançado → Desempenho e depuração:** o que só serve para depurar.
