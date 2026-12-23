---
title: Dispositivos e dados
description: O app Dispositivos, o Mapa de sensores, Ao vivo, Alertas e Relatórios — como os dados entram e como as pessoas os leem.
---

## Dispositivos

**Inventário › Dispositivos** (`/{org}/inventory?tab=devices`, D133) é o registro da organização. Todo o resto lê dele. Uma organização com Dispositivos mas sem Inventário vê só esta aba; Dados ao vivo fica no app Ao vivo.

| Aba | O que contém |
| --- | --- |
| **Dispositivos** | **Uma tabela com todos os dispositivos** (D101): modelo, número de série ou DevEUI, time, visibilidade, onde está instalado (Localização), última atividade e **últimos valores** (suas medidas decodificadas); filtro por grupo. Abrir um mostra a **visão do dispositivo**: identidade e conexão, instalação, **sensores** (uma linha por medida que ele envia, com unidade e visibilidade; um modelo cujos sensores são todos embutidos não aceita novos), **canais Modbus** (só para um controlador Modbus -- UC100, UC300, UC501: qual registrador é qual sensor), **grupos** (Gerenciar grupos cria grupos). Locais e seus pontos de abastecimento são vistos no app Locais (O que há aqui), medidores, veículos e equipamentos no Inventário. **Precisa de atenção** filtra os nunca ouvidos, em silêncio há 7+ dias ou sem local. **Analisar** abre seus dados na Análise de dados. O painel **Instalação** (Editar) é onde ele é instalado, movido ou retirado -- o mesmo painel que o Inventário e o app Locais usam (D100). **Novo dispositivo** pede fabricante e modelo; o modelo decide como ele se conecta (LoRaWAN, MQTT, HTTP, NATS, câmera, gravador, aeronave) e quais campos preencher. |
| **Provisionamento** | *Donos/admins*, nas últimas colunas da tabela: time, visibilidade, ativar/desativar e a **credencial** do dispositivo -- também na visão do dispositivo (**Gerar credencial**: o token é mostrado uma vez; para um KS-3000 Wi-Fi, com o que digitar no medidor). Dispositivos e gateways LoRaWAN não recebem: enviam pelo servidor de rede (D111). |
| **LoRaWAN** | **O espelho de cada servidor de rede:** seus dispositivos, gateways, registro e comandos, em cada conexão ChirpStack ou ThingPark. |

**Como os dados chegam:**
1. O dispositivo publica por uma de suas conexões.
2. O zc8 **decodifica uma vez**, com o decodificador do modelo.
3. A leitura é guardada no InfluxDB e publicada ao vivo.

**Tipos** de dispositivo: dispositivo final, gateway, câmera, gravador (seus canais são dispositivos filhos) e
aeronave. **Comandos** para dispositivos LoRaWAN saem um downlink por uplink, e cada um é conferido pelo
uplink seguinte.

**O formulário do dispositivo (D141):** todo dispositivo mostra sua identidade e, em LoRaWAN, seu servidor de rede; credencial NATS só para dispositivos que falam com o NATS diretamente (não LoRaWAN). Um dispositivo que só lê medidores -- um UC100, um contador de pulsos -- fica instalado **com seus medidores**: seu formulário são os medidores que ele lê (*Medidores no barramento RS-485*, ou as entradas de pulso) e onde eles estão; seus sensores e canais vêm deles. **Instalado em (D144)** é um medidor, nunca um lugar; D155: os medidores são vinculados no seu ponto de abastecimento em **Locais** (*Medidores* do ponto › o medidor › *Quem o lê*) -- o formulário de Dispositivos os lista. Um medidor tem **um só leitor** (o UC100 é o mestre Modbus, seus medidores os escravos -- dois mestres no mesmo medidor colidem no barramento); um leitor pode ler vários medidores. Os demais dispositivos mantêm a instalação, com sensores e canais Modbus recolhidos.

## Mapa de sensores

`/{org}/maps` mostra o campus num mapa de satélite: todo ativo com coordenadas e os valores mais recentes dos
seus dispositivos. Camadas:
- **sensores;**
- **fluxos de água e energia:** arestas dirigidas entre prédios, animadas pelo seu medidor (o antigo Mapa de fluxos);
- **chamados de Manutenção:** pinos vermelhos, amarelos e verdes;
- **aeronaves** do app Drones.

Gestores posicionam ativos e editam fluxos.

**Camadas como chips (D136):** as camadas são chips no topo do mapa, como no Google Maps -- Sensores, Lugares,
Energia, Água, Câmeras, Chamados, Veículos, Calor, cada uma com sua contagem; um clique liga ou desliga, a seta de um
chip abre suas opções (Sensores: tipos de sensor e grupos; Energia: Tensão / Corrente / Potência; Calor: a métrica).
Os botões dos gestores que ainda cabem aqui (relatar um problema; editar fluxos enquanto não vêm da árvore de
abastecimento) vêm depois dos chips (D138: sem os chips de estado ao vivo, *fluxos da árvore de abastecimento* e
*posicionar câmeras*), tudo numa linha só: **<** e **>** deslizam a linha quando ela não cabe (D137). **Mapa | Satélite** é o quadrado no canto inferior esquerdo, como no Google Maps (no 3D liga ou desliga os rótulos; D139). 2D | 3D, inclinação e *Definir
como visão padrão* ficam no canto inferior direito; a página cabe na janela, então eles nunca pedem rolagem. As opções de um chip abrem logo abaixo dele, acima dos painéis laterais, que são estreitos para o mapa vir primeiro. Os nomes dos pontos de abastecimento nas linhas de fluxo só aparecem a partir do zoom 18 (antes, um ponto), e no 3D os fluxos também se movem: pontos percorrem cada linha no seu sentido, mais rápido numa linha ao vivo.

**Prédios agrupam seus dispositivos (D136):** um dispositivo dentro de um prédio que tem pino no mapa não é desenhado
sozinho: é contado no pino do prédio. Clicar no pino abre o prédio:
- **à esquerda:** os andares, salas e zonas do prédio, cada um com quantos dispositivos há nele;
- **à direita:** os números do lugar escolhido -- só os que ele tem (D139: temperatura, umidade, CO₂, pessoas, ocupação, potência... do prédio, de um andar ou de uma sala) -- seus **pontos de abastecimento** com todas as leituras atuais dos seus medidores (potência, corrente, tensão, fator de potência, energia, vazão, nível...; D141) e seus dispositivos,
  agrupados por andar e sala, cada um com seus últimos valores; um dispositivo abre seus gráficos, números e comandos
  no mesmo painel.
Os dispositivos do prédio aberto voltam a aparecer no mapa, espalhados dentro dele. Sem prédio aberto, o painel da
esquerda é a **árvore de Lugares** inteira (com busca); clicar num lugar **leva o mapa até ele** (seu contorno, seu pino
ou o lugar acima mais próximo que tenha um) e abre seu prédio, ou o próprio lugar fora de prédios. O painel pode ser
escondido e trazido de volta pelo botão **Lugares**. Quando o lugar escolhido -- ou o andar ou prédio acima dele -- tem uma planta de engenharia (enviada em Lugares), um botão **Planta** a abre sobre o mapa, entre os painéis: salas coloridas por uma métrica (só as que ele tem), dispositivos sobre ela; uma sala abre essa sala, um dispositivo seus gráficos. Na camada **Energia** as linhas mostram **Potência** (kW) ou **Corrente @ Tensão** (*50 A @ 220 V*: a soma das fases, senão a corrente média; a tensão fase-neutro, senão fase-fase).

**Vistas dos lugares e viagens (D144):** um site ou prédio pode ter a **vista da organização** -- quem pode editar o lugar o escolhe, enquadra (2D ou 3D, com inclinação e direção) e clica em **Salvar como vista de {lugar}** (canto inferior direito); todos passam a voar até ali com essa câmera, e o mapa abre na vista do primeiro site. **Definir padrão** continua sendo só seu (neste navegador) e vale mais que a vista de abertura da organização. O mapa **viaja** entre lugares: perto, desloca e aproxima num só movimento; para um site distante, sobe, atravessa e desce (no 3D, sobe sobre o ponto médio e desce no lugar).

## Ao vivo

`/{org}/live` lista tudo que está chegando agora, por dispositivo, ativo ou sensor. Clique numa leitura para
fixar seu gráfico em tempo real no topo. Os gráficos são o mesmo grupo de gráficos de todos os outros apps:
zoom e arraste, cursor ligado e detalhe carregado no zoom.

## Alertas

`/{org}/alerts` (área Alertas & Relatórios). Uma **regra** observa as leituras de um dispositivo, opcionalmente
de um sensor:
- **regras ao vivo** conferem cada leitura nova;
- **regras de consulta** conferem a cada poucos minutos um agregado (média, mín., máx., soma, aumento, contagem, último) numa janela, contra um limite ou como variação % sobre a janela anterior.

Quando uma regra começa a **disparar**, abre um evento e avisa:
- por **e-mail** aos endereços da regra;
- **na plataforma:** donos, admins e o autor.

Um intervalo mínimo evita repetições. O modo `agent_offline` observa os agentes de campo (players do
Quiosque, agentes de TV, PCs de laboratório) em vez de um sensor.

O modo **problema em site** (donos e admins) observa os sites gerenciados (D84): offline, dados à espera de envio,
disco cheio, uma atualização que falhou ou atrás da versão mais recente.

Abas: Visão geral, Regras, Histórico.

## Relatórios

`/{org}/reports`. Relatórios em **PDF ou planilha**, gerados no servidor a partir de modelos, sobre qualquer
seleção de ativos, dispositivos e sensores:
- **extrato de energia:** kWh e custo, no formato de conta de luz;
- **extrato de água:** m³;
- **relatório de dados:** estatísticas, gráficos de tendência, leituras brutas opcionais;
- **relatório de alertas.**

Cada um pode ser baixado, enviado por e-mail ou **agendado** (diário, semanal, mensal, no horário local da
organização). O trabalho agendado roda em uma réplica da API por vez (o líder dos jobs em segundo plano).

## Análise de dados

`/{org}/analysis` (D89–D91, D100): **o único lugar para explorar dados**, em dois modos (cada um aparece quando o plano da organização o inclui):

- **Construtor** (era Dispositivos › Consulta): escolha sensores, um período e um formato -- gráfico, tabela, CSV, Parquet, PDF -- pela API de séries temporais. O link **Analisar** de um dispositivo abre com os sensores dele escolhidos; **Abrir em SQL** leva a seleção.
- **SQL:** **SQL sobre todas as leituras que a organização guarda**, por anos, no data lake.

| Parte | O que faz |
| --- | --- |
| **Tabelas** | `readings` (toda leitura: dispositivo, tipo de sensor, horário, valor, time, ativo), `devices`, `installations` (onde cada dispositivo esteve, e quando), `assets`, `teams`, `device_models`, `sensor_types` (com as **unidades SI**). Clique numa coluna para inseri-la. Só os dados da própria organização aparecem. |
| **Consulta** | Um SELECT (SQL do DuckDB). **Executar** (Ctrl/⌘ + Enter) mostra até 10.000 linhas; **CSV** e **Parquet** baixam o resultado inteiro (até 5 milhões de linhas). **Exemplos** para começar: médias diárias, leituras por ativo, dispositivos em silêncio, mín/méd/máx por hora. |
| **Uso** | Os dados lidos e baixados no mês contra a franquia do plano (pague pelo uso, D91). |

O mesmo SQL funciona em scripts com uma chave secreta que tenha o escopo `lake` (`POST /api/v1/lake/sql`; Administração › Desenvolvedores tem exemplos).

**Canais Modbus:** um controlador Modbus (UC100, UC300) envia números de canal, não grandezas. As leituras dele só são guardadas para os canais configurados na aba **Canais Modbus** do dispositivo, cada uma como o tipo do seu sensor. As leituras de canais não configurados são descartadas e contadas.
