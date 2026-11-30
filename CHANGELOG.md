# Changelog

Tutte le modifiche rilevanti di Lanterna. Formato basato su [Keep a Changelog](https://keepachangelog.com/it/1.1.0/), versioni secondo [SemVer](https://semver.org/lang/it/).

## [Non rilasciato]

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
