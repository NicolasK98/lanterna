# Changelog

Tutte le modifiche rilevanti di Lanterna. Formato basato su [Keep a Changelog](https://keepachangelog.com/it/1.1.0/), versioni secondo [SemVer](https://semver.org/lang/it/).

## [Non rilasciato]

## [0.4.3] - 2026-12-03

### Aggiunto
- Controllo Sistema: dopo "Riavvia" la pagina segue il server (offline, di nuovo online dopo N secondi)
  e si ricarica da sola; dopo "Spegni" indica l'orario di spegnimento e si accorge della riaccensione
- Avviso "Riavvio consigliato" quando gli aggiornamenti di Debian/Ubuntu richiedono un riavvio,
  con i pacchetti coinvolti

### Modificato
- Pulsanti Riavvia e Spegni ridisegnati, con icona e una riga di spiegazione
- Le conferme di riavvio, spegnimento e programmazione compaiono nella card invece che nei popup
  del browser, e si annullano da sole dopo 10 secondi
- La pagina ricontrolla gli aggiornamenti di Lanterna ogni 30 minuti, non solo all'apertura
- Le frecce delle tendine e dei menu non toccano più il bordo destro; campi della programmazione allineati

### Corretto
- Il pulsante "Aggiorna" poteva non comparire (al suo posto l'avviso con il comando) se Docker non
  rispondeva per un attimo al primo controllo: l'esito negativo restava in memoria 10 minuti.
  Ora non viene tenuto, e se il pulsante non è disponibile l'avviso spiega il motivo
- Riavviando Lanterna dalla lista container compariva "Errore: Failed to fetch" (il container si
  fermava prima di poter rispondere). Ora la pagina mostra "Lanterna si sta riavviando…" e si
  ricarica da sola quando torna online

## [0.4.2] - 2026-12-03

### Corretto
- Con un `docker-compose.yml` senza `TZ` (installazioni precedenti alla 0.2.1) il container usava UTC:
  la programmazione mostrava l'ora sbagliata e uno spegnimento alle 02:00 scattava alle 03:00 italiane.
  Ora Lanterna usa lo stesso fuso dell'host, letto da `/etc/timezone` o `/etc/localtime`

### Modificato
- `TZ` non ha più `Europe/Rome` come valore predefinito nel compose: vuoto vale "fuso dell'host",
  impostato serve solo a forzarne uno diverso

## [0.4.1] - 2026-12-03

### Aggiunto
- Pulsante "⬆ Aggiorna a vX.Y.Z" in alto accanto a "Online" quando esce una nuova versione:
  Lanterna scarica l'immagine e si aggiorna da sola tramite un container "aiutante" temporaneo,
  con ripristino automatico della versione precedente se la nuova non parte. La pagina segue
  l'avanzamento e si ricarica alla fine. Con una versione fissata nel compose resta l'avviso
- Salute dei dischi da SMART nella tendina del disco: settori riallocati, in attesa e non
  correggibili (errori del supporto per NVMe), con l'aumento nelle ultime 24 ore. Se sono sopra zero
  accanto al disco compare "● ATTENZIONE" con un consiglio su cosa fare

### Modificato
- Tailscale: l'elenco mostra tutti i dispositivi online della rete, prima quelli "in uso" (con
  connessione diretta o relay), poi gli altri con "online". Per capire se un dispositivo scambia
  traffico col server si usano anche i byte trasferiti e l'ultimo handshake, non solo il campo "Active"
- Nota del traffico di rete più chiara: "Internet + rete locale", con spiegazione al passaggio del mouse

### Corretto
- Un dispositivo collegato via Tailscale poteva non comparire tra i connessi ("Nessun dispositivo
  connesso in questo momento") anche con una connessione attiva
- Nomi dei servizi di sistema con caratteri codificati (es. "system-systemd\x2dfsck" ora è "systemd-fsck")

## [0.4.0] - 2026-12-02

### Aggiunto
- In Stato Rete, la scheda di rete principale con velocità del collegamento (100 Mbps, 1 Gbps, 2.5 Gbps...).
  Cliccandola: IP locale, gateway, IPv6, MAC, duplex, MTU, velocità attuale e traffico ricevuto/inviato
  negli ultimi 30 minuti, nelle ultime 24 ore e per mese (ultimi 12 mesi, salvati in `/data/traffic.json`)
- Cliccando su un disco: attività nelle ultime 24 ore a fasce di 10 minuti (attivo, fermo, standby),
  dati letti e scritti, container e servizi che lo hanno usato (cgroup v2), risvegli dell'HDD con
  orario e responsabile, accensioni del motore e usura da SMART. Salvato in `/data/disks.json`

### Corretto
- Il badge della programmazione mostrava "⏻", che su Android compare come carattere sconosciuto:
  ora indica "Spegnimento 23:30" o "Riavvio 23:30"
- La lettura SMART poteva risvegliare un HDD in standby ogni volta che la dashboard era aperta:
  ora smartctl usa `-n standby` e un HDD fermo da più di 10 minuti non viene interrogato

## [0.3.1] - 2026-11-30

### Aggiunto
- Sotto Tailscale, i dispositivi connessi in questo momento al server: nome, utente, IP e
  tipo di connessione (diretta o tramite relay), più il numero di altri dispositivi online

### Modificato
- Sugli schermi larghi (da 1000px) le card sono disposte su due colonne da massimo 640px:
  ogni card va nella colonna più corta e la disposizione si aggiorna quando cambiano le altezze
- Tailscale è facoltativo: se non è installato la card Rete non compare (prima mostrava "N/D" o "ERRORE")
- Compose: si monta la cartella `/run/tailscale` invece del socket, così su un host senza Tailscale
  Docker non crea una cartella al posto del socket che impedirebbe poi a tailscaled di avviarsi

## [0.3.0] - 2026-11-30

### Aggiunto
- Cliccando su un container si apre un pannello con immagine, versione, tag, data, digest e progetto compose
- Controllo aggiornamenti per container (digest locale confrontato con il registro) e pulsante "↻ Controlla"
- Pulsante "Aggiorna": scarica la nuova immagine, ricrea il container con la stessa configurazione
  (ripristino automatico in caso di errore) ed elimina le immagini non più usate
- Programmazione di spegnimento o riavvio dell'host a un orario, una volta o ogni giorno.
  Salvata in `/data/schedule.json`; un orario perso mentre il server era spento non viene mai eseguito in ritardo

### Modificato
- Indicatore di aggiornamento compatto (pallino ↑) accanto al nome del container
- Programmazione in una tendina chiusa, con badge dell'orario quando è attiva
- La lista container non viene più ridisegnata se i dati non cambiano (niente animazioni ripetute)

### Documentazione
- Il README indica la compatibilità con qualsiasi server Linux, non solo Ubuntu

## [0.2.1] - 2026-11-06

### Aggiunto
- `/healthz` riporta la memoria del processo (rss, heap) per la diagnostica
- Fuso orario configurabile con `TZ` (default `Europe/Rome`)
- `package-lock.json` generato automaticamente da GitHub Actions

### Modificato
- La dashboard smette di aggiornarsi quando la scheda è nascosta e riprende quando torna visibile
- Heap di Node limitato a 96 MB (`NODE_OPTIONS`) per contenere la crescita della RAM
- Compose: `init: true`, filesystem in sola lettura con `/tmp` in RAM, `mem_limit: 192m`
- Spegnimento pulito su `docker stop` (prima attendeva 10 secondi il kill forzato)

### Corretto
- Nel `docker-compose.yml` della repo la riga `image:` era finita dentro un commento

## [0.2.0] - 2026-11-05

### Aggiunto
- Barra unica con la RAM usata da ogni container, la quota del sistema e la memoria libera
- Limite alla dimensione dei log nel `docker-compose.yml` (3 file da 1 MB)

## [0.1.0]

Prima versione pubblica.

### Aggiunto
- Monitoraggio CPU (utilizzo e temperatura), RAM e uptime
- Spazio dischi con stato SMART e temperatura reali
- Gestione container Docker: avvio, arresto, riavvio
- Stato di Tailscale tramite LocalAPI
- Riavvio e spegnimento dell'host via systemd-logind
- Abbinamento dispositivi con codice e gestione dei dispositivi abbinati
- Avviso quando è disponibile una nuova versione
- Installabile come app (PWA) sulla schermata Home
- Configurazione tramite `.env`, immagine su GHCR per amd64 e arm64
