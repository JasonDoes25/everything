# Offline and local Help Desk

This fork is being converted from Puter-hosted storage and identity to a standalone local application.

## Docker deployment

Requirements:
- Docker Desktop with Docker Compose.
- Internet access for the first image build, unless the required images and npm packages have already been cached.
- No internet connection is required for normal operation after the images have been built.

1. Open this folder in a terminal.
2. Copy `.env.example` to `.env`.
3. Set two different, long random alphanumeric values for `POSTGRES_PASSWORD` and `SETUP_KEY` in `.env`.
4. Start the application:

```powershell
docker compose up -d --build
```

5. Open [http://localhost:3000](http://localhost:3000).
6. On first launch, create the administrator account and enter the `SETUP_KEY` from `.env`.
7. Create the first Help Desk.
8. Open **Admin → Team**. The local administrator can create local accounts. Create an account for each teammate, then create an invitation link for that person.
9. Teammates open the invitation link, sign in using their local account, and join the Help Desk.
10. Users can change their password from their profile menu. The local administrator can reset another user's password from **Admin → Team → Local accounts**.

To stop the application:

```powershell
docker compose down
```

The database and uploaded files are stored in named Docker volumes. Stopping or recreating containers does not remove those volumes. **Do not use `docker compose down -v` unless you intend to delete the Help Desk data.**

## Local development without the application container

Use Node.js 24 or later and a PostgreSQL server.

1. Copy `.env.example` to `.env` and configure the database and setup key.
2. Install dependencies:

```powershell
npm install
```

3. Start the database service if using the Compose database:

```powershell
docker compose up -d helpdesk-db
```

4. In one terminal, start the API:

```powershell
npm run server
```

5. In another terminal, start the Vite frontend:

```powershell
npm run dev
```

Open [http://localhost:5291](http://localhost:5291).

## Current offline-build limitations

- Puter login, cloud storage and worker deployment have been replaced in the main application path.
- Email inbox polling and outgoing email notifications are disabled. SMTP support can be added separately.
- The Puter AI writing assistant is unavailable offline.
- Help Desk records are stored in PostgreSQL; attachments are stored in the persistent local files volume.
- Local accounts are managed by the system administrator. A user must have a local account before joining through a Help Desk invitation.
- The original Puter worker and deployment modules remain in the source tree for reference, but are not part of the standalone server startup path.

## Backups

Back up both persistent stores:
- PostgreSQL database volume (users, sessions, tickets, messages, settings and metadata).
- Help Desk files volume (uploaded attachments).

A database-only backup is incomplete because it does not include attachment bytes. Store backups outside the Docker host and periodically test restoration.
