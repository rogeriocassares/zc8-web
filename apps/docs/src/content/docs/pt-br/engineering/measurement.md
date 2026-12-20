---
title: "Modelo de medição"
description: "D128/D129: os tipos de sensor decidem o abastecimento; pontos de abastecimento, medidores e dispositivos; um ponto de medição é um ponto de abastecimento ou um lugar que algo mede; veículos com barramento CAN e GPS."
---

**Situação: decidido e construído em 2026-12-17 (com o usuário)**: D128 (o tipo de sensor decide o abastecimento, o
sensor é atribuído, medidores, veículos, opção B) e depois D129 (pontos de abastecimento). Ainda não construído:
`can_signals` e o decodificador CAN (aguardando o arquivo DBC de um veículo), editar as entradas de um modelo em
/admin › Catálogo, o x/y de um ponto de abastecimento numa planta (o pino no mapa é a posição própria dele).

## As palavras

| Palavra | Responde | Onde fica | Exemplo |
| --- | --- | --- | --- |
| **Tipo de sensor** | Que tipo de grandeza? | `sensor_types`, sincronizado de `packages/go-parse/record/units.go` | `energy_a_plus`, kW·h, energia / total |
| **Sensor** | Qual, em qual dispositivo? | `sensors` (por organização: dispositivo, tipo, `device_index`) | o `energy_a_plus` do medidor 12 |
| **Leitura** | Que valor, e quando? | InfluxDB / o lake (`sensor_type` + `device_id` + hora), `LAST`, rollups | 1834,2 kW·h às 10:15 |
| **Entrada** | Qual porta física do dispositivo? | o catálogo do modelo (`device_model_inputs`) | entrada de pulso 1, entrada analógica 1, o barramento RS-485, o barramento CAN |
| **Dispositivo** | Uma caixa que envia (ou recebe) dados. O item principal do Inventário | `devices` | KS3000, UC100, UC300, WS101, uma estação meteorológica, um hidrômetro com rádio |
| **Medidor** | Um instrumento que mede e não envia nada; ligado a uma entrada de um dispositivo | `assets` categoria `meter` + um item do Inventário | um hidrômetro sem rádio, um medidor de energia RS-485, uma sonda de nível 4-20 mA |
| **Ponto de abastecimento** | Um local de uma rede de abastecimento, num lugar (ou dentro de outro ponto de abastecimento) | `assets` categoria `supply` (sem item no Inventário) | um quadro elétrico, um circuito dele, uma caixa d'água, a entrada de água de um prédio |
| **Ponto de medição** | Não é um registro: o estado de um ponto de abastecimento (ou de um lugar) que algo mede | um dispositivo instalado nele / um medidor nele | o QGBT-A depois que o KS3000 dele é instalado |
| **Veículo** | Um transportador móvel de dispositivos; sua posição vem do GPS | `assets` categoria `vehicle` + um item do Inventário | um carro, um carro de corrida, um trator |

"Canal" não é mais uma palavra geral: fica só dentro de `modbus_channels` (o mapeamento de registradores de um sensor
Modbus, D109). "Equipamento" é o que não é nada disso (válvulas, bombas, PCs de laboratório, máquinas) até serem
definidos. "Instalação" é só o ato de instalar um dispositivo (D86): seu histórico, seu painel.

## As regras

- **O tipo de sensor decide o abastecimento** (`supply_utility`, `supply_role`), nunca o modelo do dispositivo: um modelo
  pode medir sozinho e ler um medidor ao mesmo tempo (um KS3000: sua própria energia, mais pulsos de um hidrômetro).
- **O sensor é atribuído**, não o tipo: um medidor trifásico tem o mesmo tipo três vezes, um UC100 pode ler dois
  medidores que informam `energy_a_plus`.
- **Uma leitura pertence ao ponto de abastecimento onde está o seu elemento de medição.**
  - Um sensor **embutido** (o dispositivo mede sozinho) pertence ao ponto de abastecimento onde o dispositivo está instalado.
  - Um sensor numa **entrada ligada a um medidor** pertence ao ponto de abastecimento onde o medidor está, onde quer que o
    dispositivo esteja.
  - Um sensor cujo tipo não é de abastecimento (um botão, uma temperatura) só é atribuído quando ligado a um medidor (o
    nível de combustível de um controlador de gerador acompanha o controlador); senão, fica do dispositivo.
- **O abastecimento é medido em pontos de abastecimento, nunca direto num lugar (opção B).** Um dispositivo que mede
  energia, água ou gás por conta própria não pode ser instalado numa sala, num andar ou num prédio: a rota de instalação
  responde 409 `needs_supply_point`, e Dispositivos › Instalação oferece um novo ponto de abastecimento ali (tipo, nome,
  código) e instala o dispositivo nele num passo só. Salas e andares recebem os outros dispositivos (um sensor de ar, um
  contador de pessoas, um contador de pulsos ligado a um medidor em outro lugar): **um lugar com um dispositivo também é
  medido**, só que não como abastecimento.
- **Os circuitos de um quadro são pontos de abastecimento dentro do quadro** (QGBT-A › Circuito 1), cada um com seu
  dispositivo e seu histórico. O nível e a saída de uma caixa d'água se distinguem pelo papel do sensor (condição vs.
  total), não por nós separados; um ponto de abastecimento que só informa um estado pode ser marcado como `condition`
  (nunca alimentado, nunca alimenta, nunca somado).

| Caso | Registros | Para onde vão as leituras |
| --- | --- | --- |
| Hidrômetro sem rádio + EM300-DI | medidor (hidrômetro) no ponto de abastecimento "Entrada A"; dispositivo (EM300-DI) ligado a ele pela entrada de pulso | Entrada A |
| Hidrômetro com rádio | um dispositivo instalado no ponto de abastecimento | esse ponto de abastecimento |
| KS3000 no Quadro W, com a entrada de pulso ligada a um hidrômetro na Entrada A | um dispositivo no Quadro W; um medidor na Entrada A | energia no Quadro W, pulsos na Entrada A |
| UC100 com dois medidores RS-485 | um dispositivo no Quadro W; dois medidores no barramento RS-485 dele, cada um no seu circuito | o ponto de abastecimento de cada medidor |
| Estação meteorológica, botão WS101, sensor de ar | um dispositivo instalado no lugar | o dispositivo e o lugar; nunca numa árvore de abastecimento |

## Como as coisas são criadas (as telas)

| Para criar | Onde | O que acontece |
| --- | --- | --- |
| Um ponto de abastecimento (um quadro, uma caixa d'água, uma entrada de água) | **Lugares › um lugar › O que há aqui › + Ponto de abastecimento** (tipo, nome, código), ou **Energia / Água › Abastecimento › Adicionar ponto de abastecimento** | `POST /api/registry/v0.1/supply-points` |
| Um circuito dentro de um quadro | o cartão do quadro em O que há aqui › **Circuito dentro** | um ponto de abastecimento dentro do ponto de abastecimento |
| Um ponto de abastecimento medido | o cartão do ponto › **Instalar um dispositivo**, ou o painel **Instalação** do dispositivo (Dispositivos, Inventário) | o dispositivo é instalado nele; seus sensores são atribuídos |
| Um ponto de abastecimento e seu dispositivo de uma vez | o painel Instalação do dispositivo: escolha o lugar; para um dispositivo que mede abastecimento ele pede o novo ponto | `PUT .../devices/:id/installation {asset_id, supply: {name, type, code}}` |
| Um medidor (um hidrômetro sem rádio) | **Inventário › Novo equipamento** (tipo hidrômetro), depois o item dele › **Instalar num ponto de abastecimento** | um medidor nesse ponto de abastecimento |
| A entrada de um dispositivo ligada a um medidor | o painel **O que ele mede** do dispositivo › entrada › ligada a | `PUT .../devices/:id/inputs/:input {meter_id}` |
| O que alimenta o quê | o cartão do ponto › **Abastecimento**, ou Energia / Água › Abastecimento | `PUT .../supply-points/:id/supply {utility, fedBy, serves, measure}` |

## Medidores: modelos e configuração (D130)

- **O catálogo de medidores** (`meter_models`, da plataforma, fabricantes em comum com o catálogo de dispositivos):
  fabricante, modelo, o que ele é (`energy_meter`, `hydrometer`...), utilidade, **interface** (`rs485` / `pulse` /
  `analog` / `mbus`) e, para RS-485, a configuração serial padrão e o perfil de registradores do UC100
  (`apps/api/src/modbus/profiles.json`, da planilha do UC100). Já cadastrados: Kron Mult-K Série 2 e Mult-K NG (8N2,
  9600), Schneider PowerLogic PM810MG e PM5500, ABB ETE-30 (o medidor que a lista de UC100 chama de ETE-50; 8N2, 9600, a
  confirmar), Saga Woltmann DN80 e Elster V170 (pulso). Mapas de registradores e constantes de pulso nunca são digitados de
  memória. Administradores da plataforma editam o catálogo em **/admin › Catálogo › Catálogo de medidores**.
- **A configuração de cada medidor** (`meter_configs`, no item do Inventário › **Configuração do medidor**): modelo,
  número de série e, para RS-485, o **slave id Modbus** e a configuração serial (sobrepõe a do modelo) e, em alguns
  modelos, os valores nominais. O item também mostra quem o lê.
- **Os litros por pulso de um hidrômetro de pulso são do modelo** (`meter_models.liters_per_pulse`), fixos e mostrados só
  para leitura no medidor: Saga Woltmann DN80 = 1000 L por pulso, Elster V170 = 1 L por pulso. Os pulsos ficam guardados
  como foram enviados (`pulse_count`); só os painéis e o balanço os convertem em m³. Um medidor que informa m³ por conta
  própria mantém esse valor.
- **Ligar um UC100 a um medidor**: visão do dispositivo UC100 › Medidores no barramento RS-485 › **Adicionar medidor** ›
  *Medidor*: um novo, ou um medidor que já existe -- o modelo escolhe o perfil de registradores, o slave id e o ponto de
  abastecimento vêm preenchidos, e a configuração serial é conferida com a do barramento (uma porta RS-485, uma
  configuração). O medidor então guarda o seu slave id. Um UC100 lê vários medidores, um slave id cada.
- **Valores nominais (ABB ETE-30)**: alguns modelos informam em relação à configuração do próprio medidor -- o mapa do ETE-30
  (da planilha, todo registrador *inferido*: código de função 03/04 e o deslocamento de endereço ainda a validar) dá
  bruto × primário / 16384 para corrente, tensão e potência, bruto / 16384 para o fator de potência e bruto × 50 / 8192 para
  a frequência. Os **valores nominais** do medidor (corrente primária com a relação do TC, tensão e potência, na
  Configuração do medidor) entram na escala de cada canal quando um UC100 se conecta; sem eles o UC100 recusa o
  planejamento. As energias em campos separados (MWh / kWh / Wh) e o seletor de unidade de Q / S ainda não estão mapeados.
- **Um medidor tem uma utilidade**, do modelo ou do tipo. Uma caixa que mede duas utilidades são dois medidores em dois
  pontos de abastecimento.
- **Litros por pulso no balanço**: um contador de pulsos ligado a um medidor usa os litros por pulso do modelo desse
  medidor antes do valor por dispositivo das configurações de Água.
- **Totalizadores próprios**: um medidor que informa o seu volume total de água usa `water_volume` (m³, água / total);
  `water_flow` continua sendo o do EM300-DI (o histórico mantém o nome).
- Ainda não construído: uma rotação de grandezas sobre os medidores de um UC100 (a desenhar: cada passo reescreve os canais
  do UC100 por downlink), os ultrassônicos SS-4 / SS-16 (faltam a interface e o mapa de registradores).

## Veículos e drones

Um veículo não é um ponto de abastecimento, um medidor nem um equipamento: é um **transportador** que se move.

- **Categoria `vehicle`** na árvore, com um item do Inventário (é patrimônio). O pai é o seu **lugar-base** (garagem, hangar): onde ele fica
  e onde aparece quando não há posição recente.
- As caixas nele são **dispositivos instalados nele**, pela mesma rota de instalação de sempre (D100), então trocar um data logger ou um
  rastreador mantém o histórico do veículo (`device_installations`).
- **Seus sensores nunca são atribuídos a uma árvore de abastecimento**: abastecimento precisa de um ponto de abastecimento. Um carregador
  num ponto de abastecimento (D60) é abastecimento; o carro que ele carrega, não.
- **Posição = GPS.** A `latitude` / `longitude` mais recente (`LAST`) entre os dispositivos instalados nele; mais antiga que 24 h, ele
  aparece no lugar-base. Nada é copiado para as coordenadas da árvore.
- **ECUs e o barramento CAN.** O data logger no barramento é o dispositivo; o barramento CAN é uma das entradas dele (tipo `can`); cada ECU é
  um **nó do barramento** (nome e endereço de origem), não um medidor nem um item do Inventário. Cada sinal decodificado é um sensor,
  mapeado por uma linha de `can_signals` (barramento, id do frame, ECU, sinal, bit inicial, tamanho, ordem dos bytes, fator, offset), como
  `modbus_channels`. As definições dos sinais vêm só do arquivo DBC do veículo, nunca digitadas nem adivinhadas. Este também é o passo que
  leva a telemetria de veículos para o pipeline NATS (D85).
- **Drones continuam dispositivos** (D55): a aeronave é uma caixa com seu próprio GPS, atitude e bateria.

## Banco de dados

| Mudança | O quê |
| --- | --- |
| `sensor_types.supply_utility`, `supply_role` | do vocabulário (`units.go`): utilidade energy / water / gas / `any` (a do medidor) / nenhuma; papel `total` / `rate` / `condition` / nenhum |
| `device_model_inputs` | as portas de um modelo: tipo `pulse` / `analog` / `digital` / `rs485` / `can`, e os tipos de sensor que cada uma pode produzir (embutido = sem linha). Preenchida só a partir de decodificadores, perfis e manuais |
| `assets.category` | `place`, `supply`, `meter`, `vehicle`, `equipment` (D129: `installation` e `point` viraram `supply`) |
| `assets.utility`, `assets.measure` | a utilidade de um ponto de abastecimento (do tipo, senão a do primeiro sensor atribuído a ele) e `condition` para um que só informa um estado |
| `sensors.asset_id`, `meter_id`, `input` | o ponto de abastecimento ao qual um sensor está atribuído; o medidor ligado à sua entrada |
| `sensor_attributions` (`supply_id`, `supply_name`, `meter_id`) | intervalos de tempo mantidos por um trigger na atribuição do sensor, então trocas guardam o histórico |
| `supply_links` (`supply_id`, `fed_by`), `supply_serves` (`supply_id`, `place_id`) | a árvore de abastecimento (D108), renomeadas de `point_supply` / `point_serves` |
| `can_signals` (não construído) | o mapeamento CAN de um sensor (acima) |
| Leituras | sem mudança: nenhuma tag nova no InfluxDB. O histórico de um ponto de abastecimento são as leituras dos sensores atribuídos a ele em cada intervalo |

## Código

- Uma função decide a atribuição: `apps/api/src/measure/attribute.ts` `attributeDevice` (chamada pela rota de instalação, pela ligação de
  entradas, pelo Adicionar medidor do UC100 e quando um medidor muda de lugar, `attributeMeter`); `builtInUtilities` para a opção B.
- Uma porta de entrada por nó: `registerSupplyPoint` (e `registerEquipment` repassa os tipos de abastecimento a ela), `registerPlace`,
  `registerEquipment` (medidores, veículos, equipamentos), `registerDevice`.
- Rotas: `POST /api/registry/v0.1/supply-points`, `PUT .../supply-points/:id/supply`, `GET .../supply` (`supplyPoints`),
  `GET .../supply/balance`, `GET .../supply/live`, `GET .../devices/:id/measures` (`supplyPoint` por sensor).
- Tipos: `@zc8/types` `EQUIPMENT_TYPES` papéis `supply` / `meter` / `transmitter` / `vehicle` / `other`, `categoryOfType`.

## Tipos de sensor e abastecimento

Todo tipo fora da lista: sem utilidade, sem papel.

| Tipos de sensor | Unidade | Utilidade | Papel | Nota |
| --- | --- | --- | --- | --- |
| `energy_a_plus` | kW·h | energy | total | energia ativa importada: o balanço |
| `energy_a_minus` | kW·h | energy | total | energia ativa exportada (geração) |
| `energy_q_plus`, `energy_q_minus`, `energy_s_total` | kvar·h, kV·A·h | energy | total | reativa / aparente: mostrada, fora do balanço em kW·h |
| `power_p_total`, `power_p1..3`, `power_q_total`, `power_q1..3`, `power_s_total`, `power_s1..3` | W, var, V·A | energy | rate | |
| `voltage_*`, `current_*`, `frequency`, `power_factor*` | V, A, Hz | energy | condition | |
| `frequency_bus` | Hz | energy | condition | a frequência do barramento do gerador: o lado do barramento de um quadro de transferência (perfil DSE8660 MKII, via um UC100) |
| `fuel_level`, `engine_speed` | %, r/min | nenhuma | nenhum | do próprio gerador (perfil DSE8610 MKII) |
| `horimetre` | h | nenhuma | nenhum | o horímetro do próprio KS3000 |
| `water_flow` | m³ | water | total | chamado de vazão, mas é um volume acumulado (EM300-DI: pulsos × conversão) |
| `water_volume` | m³ | water | total | o totalizador do próprio medidor (um hidrômetro ultrassônico em RS-485) |
| `water_level` | m | water | condition | unidade ainda não verificada |
| `water_pressure` | bruto | water | condition | sem calibração |
| `pulse_count`, `c1_count`, `c2_count` | contagem | any | total | um contador assume a utilidade do seu medidor; sem medidor, não é abastecimento (EDP-1/2 do KS3000 = `c1_count` / `c2_count`) |
| `current_loop`, `voltage_input` | mA, V | any | condition | uma entrada analógica: a sonda (medidor) dá a utilidade e a escala |
| `pulse_conv`, `water_conv` | | nenhuma | nenhum | configuração, não leituras |
| `press_count`, `motion_count`, `people_*`, `wl_*`, `digital_output` | | nenhuma | nenhum | botões, pessoas, bancadas WebLab, o estado de um relé |
