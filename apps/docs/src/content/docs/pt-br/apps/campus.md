---
title: Operação do campus
description: Energia & Água, Locais, Manutenção, Inventário, Segurança e Recarga xEV como funcionam hoje.
---

## Energia & Água

Uma área de trabalho com dois apps.

**Centro de Energia** (`/{org}/energy`) lê os medidores elétricos: dispositivos que enviam um contador de kWh
(`energy_a_plus`) ou a potência ativa total.

| O que mostra | Como é calculado |
| --- | --- |
| **Consumo** | Por dia local, a partir dos aumentos do contador (zeragens ignoradas). |
| **Demanda** | Potência média a cada **15 minutos**, somada entre medidores (a janela de faturamento da concessionária); pico do mês. |
| **Por setor** | O local de nível mais alto de cada medidor. |
| **Qualidade de energia** | Últimas tensões, correntes, fator de potência e frequência. |
| **Custo** | kWh × tarifa, projetado até o fim do mês; 6 meses de histórico. |

**Centro de Água** (`/{org}/water`):
- **hidrômetros:** contadores de pulsos, convertidos em m³ com os litros por pulso de cada medidor;
- **reservatórios:** nível em %, volume e estado baixo/alto depois que a capacidade é definida;
- consumo diário contra o mês anterior, consumo por prédio, vazão da última hora, um painel de reservatórios com tendência de 24 h.

Como funcionam:
- **Carga rápida:** os dois centros carregam em partes:
  - a parte ao vivo;
  - os dias fechados, dos totais diários guardados no PostgreSQL e em cache no navegador;
  - os meses.
- **Aba Gráficos:** um gráfico por local ou ponto de medição.
- **Pontos de medição (D94):** um medidor é instalado num ponto ("Entrada de água – Bloco A"), então trocar o medidor mantém o histórico e os totais do ponto.
- **Aba Distribuição (D108):** o que alimenta o quê, separado de onde as coisas estão. Cada ponto de medição tem uma **utilidade** (energia, água, gás), o ponto que o **alimenta** (a entrada principal alimenta um quadro de andar, o quadro alimenta circuitos) e os **locais que atende** (um circuito -> as salas que ele supre). A aba mostra a árvore com o valor ao vivo de cada ponto e o consumo deste mês, e a parcela **não medida** em cada nível (o consumo de um ponto menos o dos seus subpontos); um alerta quer dizer que os subpontos somam mais que o pai -- um medidor, multiplicador ou ligação errados. Os pontos ainda não ligados aparecem abaixo para ligar. Edite a alimentação de um ponto aqui ou nos pontos do seu local / equipamento (Locais, Inventário). Religar não reescreve o passado: as ligações ficam com datas. Um ponto medido pelo canal de um controlador (um UC100 lendo o medidor do ponto por RS-485) conta como um medidor instalado nele: o consumo e a potência ao vivo são somados por sensor (D109).
- **As linhas de fluxo do mapa** vêm da mesma árvore assim que ela existe: as linhas de energia e água do mapa de sensores mostram kW / m³/h ao vivo por ligação (as posições seguem os locais dos pontos, por enquanto).
- **Times:** `?team=` mostra a fatia de um time.
- **Quem faz o quê:** operadores criam alertas e relatórios; gestores mudam as configurações (tarifa, litros por pulso).

## Locais

`/{org}/places` (área Locais, com Manutenção).

- **Locais (D93):** o app Locais é onde a **árvore de locais** da organização é feita, e só aqui, pelos seus gestores: **campi**, **prédios**, **andares**, **salas**, **áreas comuns** e **áreas externas** (um campo de futebol, uma lavoura, um estacionamento). Inventário, Irrigação e os outros apps escolhem dessa árvore. Os sensores de uma sala, o medidor de um andar e o sensor de presença de um corredor são instalados ali (ou num ponto de medição dentro dele, mostrado com o nome do ponto), e os valores somam das salas para os andares e dos andares para os prédios.
- **Editar vários de uma vez (D114):** **Selecionar locais** acima da árvore, marque-os (ou "+ os N dentro" do local aberto) e **Editar**: time dono, onde estão, área e, para salas, zonas e áreas, uso, capacidade e reservas -- cada campo mantém o valor de cada local se você não o mudar, e a mudança vale para todos ou para nenhum.
- **Espaços (D94):** um espaço é um local que as pessoas usam -- uma sala, uma área comum ou uma área externa. Tem um uso (sala de aula, laboratório... campo esportivo, estacionamento, jardim, lavoura), uma capacidade e reservas: um campo de futebol é reservado como uma sala.
- **Contornos (D94, D105):** sites, prédios e áreas externas podem ter o contorno desenhado no mapa de satélite: clique para adicionar cantos, arraste para movê-los, clique num canto para selecioná-lo e **Excluir canto**; **Desfazer / Refazer** cada mudança (Ctrl/⌘+Z), **Limpar**, **Enquadrar**. O mapa de sensores os desenha.
- **Buscar:** a caixa acima da árvore encontra um local pelo código (`A-2` lista A-2, A-201...) ou pelo nome.
- **Códigos (D103):** cada local pode ter um **código** que o identifica enquanto o nome o descreve: bloco `A`, seu andar `A-2` (térreo `A-0`, subsolo `A-S1`), sala `A-201`, uma área externa `CAMPO-01`. Letras e dígitos, partes unidas por hífen (digitado `a 201` ou `A_201`, fica `A-201`); único na organização. Um novo andar, sala, zona ou área recebe o código preenchido a partir do código do pai; um novo prédio ou site começa vazio (a próxima letra livre aparece só como dica). Uma sala pode ficar direto num prédio sem andares (`A-001`); andares são para prédios com vários pavimentos ou uma planta por pavimento. O código é para pessoas (etiquetas, busca, sinalização); links, QR codes e instalações usam o id permanente do local (UUIDv7), então renumerar não quebra nada. Cada código aparece como uma pequena etiqueta antes do nome; um local sem código mostra só o nome, e a árvore diz quantos ainda estão sem.
- **A árvore (D102, D104):** **Todos os sites** lista todos os locais. **Arraste** um local sobre outro: na parte de cima para colocá-lo **antes**, na de baixo **depois** (reordenar, ou mover para junto dele), no meio **dentro** dele; sobre *Todos os sites* para colocar um site, prédio ou área no topo. Uma linha mostra onde ele vai ficar, um contorno quer dizer dentro. Só quem pode criar locais (donos/admins da organização, líderes de time, os gestores de prédios da organização) arrasta, só para locais que pode editar; um local só vai onde seu tipo cabe (uma sala num andar ou prédio, uma área num site, prédio ou área...), nunca dentro de si mesmo.
- **Aba Locais:** plantas (imagens enviadas) com cada sala desenhada, colorida pela métrica escolhida: temperatura, CO₂, umidade, ocupação, energia.
- **Aba Agenda:** reservas de salas e de espaços externos.
- **PCs de laboratório (D107):** um PC é patrimônio da organização: é criado em **Inventário › Equipamentos** com tipo `computer` (seu item: número, série, custo, nota fiscal) e colocado numa sala ali -- movê-lo mantém o histórico. A página da sala lista seus PCs; os gestores da sala, ou quem pode editar o PC no Inventário, mantêm hostname, sistema, lista de software (digitada ou informada pelo agente) e o token do agente. Nome, sala e custo mudam no Inventário.
- **Aba Encontrar software:** quais PCs dos laboratórios têm um programa instalado e se estão em uso. Os PCs informam pelo `pc-agent` com um token `zpc1_`.
- **Quem abre:**
  - instalado para a **organização inteira** (alunos e funcionários, sem precisar de time);
  - **times gestores** (suas concessões) cuidam de locais, plantas, dispositivos, computadores e agenda, opcionalmente só de alguns prédios.

## Manutenção

`/{org}/facilities`:
1. **Qualquer pessoa relata** um problema com poucos campos: categoria, uma linha, onde (ponto no mapa, ativo ou texto), urgência, fotos.
2. A **equipe de manutenção faz a triagem:** categoria, prioridade com prazos de resposta e de solução, duplicados, recusa.
3. Ela despacha **ordens de serviço** para os técnicos: instruções, agendamento, pausas, encerramento.
4. Quem relatou **acompanha** o chamado até o fim.

Os chamados aparecem como pinos no Mapa de sensores. Abas: Chamados, Ordens de serviço, Configurações
(categorias, prazos). Papéis: visualizadores relatam, operadores são técnicos, gestores coordenam a equipe.

## Inventário

`/{org}/inventory` (era "Almoxarifado" até a D81). O **registro patrimonial**
da organização: um registro por unidade física que a organização possui, com seu **número de patrimônio**. Não
é um estoque de consumíveis (sem quantidades); um almoxarifado é só um dos seus locais.

- **Itens:**
  - **número de patrimônio:** vindo do sistema de patrimônio da própria organização (o número da etiqueta de código de barras, digitado ou lido, nunca inventado pelo zc8) ou da sequência do próprio zc8 (prefixo + número), escolhido em Configurações;
  - número de série do fabricante, EPC RFID;
  - situação: em estoque, em uso, instalado, manutenção, perdido, baixado. **Em uso** = emprestado a uma *pessoa* (retirado, com quem está e até quando; volta com *Devolver*). **Instalado** = montado num *local, ponto de medição ou equipamento* em campo (sem pessoa nem prazo; num dispositivo, acompanha onde o dispositivo está instalado);
  - quem está com ele e até quando;
  - seu **custo**, registrado item a item, como foi comprado (veja Custos abaixo);
  - o **dispositivo** ou **equipamento** que ele *é*, e onde ele está instalado.
- **Equipamentos e armazenamento (D93, D94):** a aba **Equipamentos** cadastra equipamentos -- algo que a organização possui e que não envia dados sozinho: um hidrômetro mecânico, um quadro elétrico, um reservatório, uma bomba, um veículo -- com seu item, onde fica (um local, um ponto de medição ou outro equipamento) e se ele se move (o local de um veículo vem do GPS do seu rastreador); **Mover** guarda por onde ele passou. A aba **Armazenamento** tem armários, prateleiras e caixas, cada um dentro de um local do app Locais; o Inventário não cria campi, prédios nem salas.
- **Uma só entrada (D88):** um dispositivo é cadastrado uma vez, só a partir dos modelos do catálogo: em Dispositivos, ou aqui com **Receber dispositivo** (o mesmo formulário). O Inventário não cria dispositivos como itens comuns; o item de um dispositivo mostra fabricante, modelo, série e categoria vindos de Dispositivos, somente leitura. Dispositivos virtuais (calculados, sem hardware) não têm item.
- **Todo dispositivo também é um item aqui (D86):** cadastrar um dispositivo cria seu item. Com a numeração do zc8 ele recebe o próximo número. Com a numeração da própria organização ele aparece "a etiquetar" até a etiqueta ser lida. Um item recebido e etiquetado antes do cadastro do dispositivo passa a ser esse dispositivo quando o número dele é dado ao dispositivo (Dispositivos: editar o dispositivo, digitar ou ler o número).
- **Uma caixa, um registro (D94):** uma caixa que envia dados é um **dispositivo**; uma que não envia é um **equipamento**; cada um tem exatamente um **item**. Um hidrômetro LoRaWAN é só um dispositivo (o modelo do catálogo diz que é um hidrômetro); um contador de pulsos num hidrômetro mecânico é um dispositivo num equipamento. **Locais** (Locais) e **pontos de medição** (o que é medido, e onde) não são coisas que você possui: não têm item.
- **Histórico de instalação (D86, D100):** um dispositivo é instalado, movido ou retirado no seu painel **Instalação** -- um só painel, o mesmo em Dispositivos (Editar), no Inventário (o item de um dispositivo) e por trás dos dispositivos de um local no app Locais -- e cada mudança registra quando, quem e por quê. Um dispositivo mostra por onde passou; um local (Locais) ou um equipamento (Inventário), e cada ponto de medição neles, mostra o que o mediu e quando. Ao instalar um medidor, dá para criar o ponto de medição na hora. As leituras guardam onde foram feitas: mover um sensor não move seus dados antigos.
- **Uma só fonte para o "onde":** o item de um dispositivo está instalado onde o dispositivo está instalado. Mover o dispositivo move o item (situação *instalado* / *em estoque*). Excluir um dispositivo mantém seu item, desligado, de volta ao estoque.
- **Leitura:** um leitor de código de barras USB/Bluetooth (ele digita o número) ou a câmera do celular (QR, Code 128, Code 39, EAN-13, Data Matrix) encontra o item.
- **Armazenamento:** armários, prateleiras e caixas, cada um dentro de um local.
- **Histórico:** cada movimentação fica registrada.
- **Tarefas (D63, D110):** os pacotes de trabalho do **OpenProject** da organização, quando o OpenProject está conectado: abertas, fechadas ou todas, a que cada uma se refere (um item, um dispositivo, um local, um sensor), **Nova tarefa** (criada no OpenProject, nunca no zc8) e os dispositivos **ainda não instalados**, cada um com sua tarefa de instalação ou um botão para abri-la. A ficha de um item e a visão de um dispositivo listam suas próprias tarefas abertas.
- **Etiquetas do zc8:** QR codes abrem `/w/{id}`, o item, para quem pode vê-lo.
- **Custos (D98):** cada item tem seu próprio custo, como foi comprado: a moeda (R$, US$ ou €), o preço unitário, o frete e linhas de impostos (um nome com um percentual, que incide sobre preço + frete, ou um valor -- ex.: II 60%, IPI 15%, ICMS R$ 120). O **câmbio** para a moeda da organização (Configurações) é o da data de aquisição: o zc8 preenche a PTAX de fechamento do Banco Central (num fim de semana ou feriado, a do dia útil anterior, e diz qual) e você pode digitar o câmbio realmente pago. O zc8 guarda tudo e calcula o **custo final** (preço + frete + impostos, vezes o câmbio). Informe no item (Custo › Informar custo).
- **Custos de instalação (D98):** o que custou instalar um item -- mão de obra, materiais, deslocamento, outro -- cada lançamento na sua moeda com o câmbio da sua data, ligado ao item e ao local, ponto ou equipamento onde ele foi instalado.
- **Aba Custos e relatório de instalações:** totais dos itens que você vê (custo final, quantos têm custo, em serviço e perdidos ou baixados, quanto foi pago em preços, frete e impostos, quanto foi pago em cada moeda, custos de instalação) e quebras por situação, tipo, categoria, time, local e mês de aquisição; os itens ainda sem custo, para abrir e informar. O **relatório de instalações** mostra, por local, o custo final do que está instalado ali mais o que custou instalar; escolha um local para ver cada item e lançamento com seu câmbio, ou baixe em CSV.
- **Documentos (D98):** notas fiscais, garantias e manuais -- um PDF ou uma imagem de até 10 MB, com número, fornecedor, data e valor. Anexe a partir de um item (Documentos no painel dele) ou na aba **Documentos**, onde uma nota é vinculada a todos os itens que ela cobre (por número de patrimônio, série ou QR). Os arquivos ficam no banco de dados junto com os itens, sob as mesmas regras de acesso. A aba Custos mostra quanto está com custo e sem nota fiscal.
- **Times:** cada time mantém seus itens (`?team=`); líderes editam os do seu time.

## Segurança

`/{org}/safety`. A comissão de segurança (CIPA) e os números de segurança do campus:
- **Ocorrências do trabalho** e **ocorrências do público** (visitantes): a cruz mês a mês das ocorrências por gravidade, indicadores, categorias.
- **Relatórios mensais** por sistema.
- **Painéis de recepção** (`/{org}/safety/panel/work` e `/panel/public`, D76): painéis em tela cheia para as TVs da recepção. Na página do painel:
  - **Link público:** mostrado uma vez, revogável, abre em `/s/{token}`;
  - **Mostrar num quiosque:** coloca o painel numa playlist do Quiosque.
- **Privacidade:** nada na Segurança é público por si só. Um player de quiosque só pode ler os painéis que suas telas mostram.

## Recarga xEV

`/{org}/ev`. Os carregadores de veículos elétricos da organização, operados pelo servidor **OCPP** do próprio
zc8 (`services/input/ocpp`, OCPP 1.6J e 2.0.1):

| Aba | Quem | O quê |
| --- | --- | --- |
| **Carregar** | Todo membro | Inicia e para **a própria** recarga. |
| **Minhas recargas** | Todo membro | Energia e custo por sessão. |
| **Extrato** | Todo membro | O extrato mensal. |
| **Gerenciar** | Gestores | Carregadores (cada um com sua senha OCPP), preços, cartões RFID, o extrato de todos. |

**Recarga inteligente:** o zc8 pode limitar a corrente dos carregadores (limites de recarga). As leituras do
medidor viram leituras normais (provider `ocpp`).
