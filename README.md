# mini-factory

mini-factory surveille un dépôt GitHub et lance un agent de code sur chaque issue ou pull request qui correspond à une loop. Le programme tient en 480 lignes de TypeScript environ, écrites pour être lues et modifiées pendant une formation. Il réutilise les paquets de [usine](https://docs.usine.dev) : le format des loops, la lecture de GitHub et le lancement des agents sont ceux du produit complet.

Ce dépôt est un support de cours. Il n'est pas maintenu comme un produit et ses dépendances pointent sur une version précise de usine.

## Fonctionnement

À chaque cycle, mini-factory exécute quatre étapes :

| Étape | Action | Code |
| --- | --- | --- |
| poll | Demande à GitHub les issues et pull requests modifiées. | `src/main.ts`, `src/github.ts` |
| match | Évalue le `trigger` de chaque loop sur chaque élément modifié. | `src/main.ts` |
| claim | Applique `labels.on_start`, ce qui empêche le cycle suivant de relancer le même élément. | `src/main.ts` |
| run | Crée un dossier de travail, remplit le prompt, lance l'agent, puis applique les labels de fin. | `src/run.ts`, `src/checkout.ts` |

Il n'y a ni serveur, ni base de données, ni GitHub App. L'état est dans les labels sur GitHub et dans le dossier `.mini-factory/runs`.

## Prérequis

- Node.js 22.18 ou plus récent.
- `git` et la [GitHub CLI](https://cli.github.com) connectée à votre compte : `gh auth status` doit réussir.
- [Claude Code](https://claude.com/claude-code) installé et connecté : la commande `claude` doit démarrer sans demander de connexion.
- Un compte GitHub. Le dépôt de test est créé à la première étape de l'installation ; n'utilisez pas un dépôt de production.

## Installation

mini-factory s'installe dans la copie locale du dépôt à surveiller, dans un dossier `.mini-factory`. Le dépôt n'a pas besoin d'être un projet Node.js.

1. Créez un dépôt de test privé avec un README, et clonez-le :

   ```sh
   gh repo create bac-a-sable --private --add-readme --clone
   cd bac-a-sable
   ```

   Le README est nécessaire : mini-factory part de la branche par défaut, qui doit avoir au moins un commit. Si vous avez déjà un dépôt de test, placez-vous dans sa copie locale à la place.

2. Installez mini-factory dans le dépôt :

   ```sh
   git clone https://github.com/basaltbytes/mini-factory.git .mini-factory
   npm install --prefix .mini-factory
   ```

3. Créez le label qui déclenche la première loop :

   ```sh
   gh label create ready-for-agent
   ```

   mini-factory crée les autres labels quand il les applique.

## Démarrage

```sh
node --no-warnings .mini-factory/src/main.ts
```

Au premier démarrage, le programme crée le dossier `factory/` dans votre dépôt, avec deux agents et deux loops, et le nom du dépôt déjà renseigné. Il affiche ensuite le dépôt surveillé, les loops chargées et un avertissement, puis attend votre confirmation.

Dans un autre terminal, depuis le même dossier, créez une issue avec le label :

```sh
gh issue create \
  --title "Ajouter un fichier CONTRIBUTING.md" \
  --body "Le fichier contient une phrase : les contributions passent par une pull request." \
  --label ready-for-agent
```

Au cycle suivant, le terminal de mini-factory affiche le déroulement :

```
09:00:49 #10 main/implement-issue matches "Ajouter un fichier CONTRIBUTING.md"
09:00:51   #10 on_start: labels are now [agent-working]
09:00:52 #10 main/implement-issue started   claude sonnet
09:00:52   folder .mini-factory/runs/worktrees/implement-issue-10-090051
09:00:52   log    .mini-factory/runs/logs/implement-issue-10-090051.log
09:01:14 #10 main/implement-issue finished  23 s   I opened PR #11 ...
09:01:14   resume cd .mini-factory/runs/worktrees/implement-issue-10-090051 && claude --continue
09:01:15   #10 outcome pull-request-opened: labels are now []
09:01:24 #11 main/review-pr matches "Add CONTRIBUTING.md"
09:01:25   #11 on_start: labels are now [agent-reviewing]
09:01:26 #11 main/review-pr started   claude sonnet
09:01:41 #11 main/review-pr finished  16 s   Posted the review on PR #11 ...
09:01:43   #11 outcome approved: labels are now [agent-approved]
```

`Ctrl-C` arrête le programme.

Git ignore `.mini-factory/` dans cette copie : le programme l'ajoute à `.git/info/exclude`. Le dossier `factory/` contient vos loops ; vous pouvez le commiter.

## Options

Les options s'ajoutent à la commande de démarrage :

```sh
node --no-warnings .mini-factory/src/main.ts --parallel 2 --every 30
```

| Option | Effet | Valeur par défaut |
| --- | --- | --- |
| `--parallel <n>` | Nombre de runs en même temps. Les autres attendent leur tour. | `1` |
| `--every <secondes>` | Intervalle entre deux cycles. | `15` |
| `--factory <dossier>` | Dossier qui contient `usine.yaml`, les agents et les loops. | `factory` à la racine du dépôt |
| `--once` | Exécute un seul cycle, attend la fin des runs, puis s'arrête. | désactivé |
| `--yes` | Démarre sans demander de confirmation. | désactivé |

Avec `--parallel 1`, le terminal affiche aussi le texte et les commandes de l'agent pendant le run. Avec une valeur supérieure, il n'affiche qu'une ligne par événement ; le détail est dans les fichiers de log.

## Suivi d'un run

Chaque run a son dossier de travail et son fichier de log, tous deux nommés d'après la loop, le numéro de l'élément et l'heure de départ.

- **Pendant le run** : `tail -f .mini-factory/runs/logs/implement-issue-10-090051.log` affiche le texte de l'agent et ses appels d'outils.
- **Après le run** : la session de l'agent est une session Claude Code ordinaire. Pour la rouvrir et poser une question à l'agent :

  ```sh
  cd .mini-factory/runs/worktrees/implement-issue-10-090051 && claude --continue
  ```

Un dossier de travail est un worktree git de votre copie locale. Deux agents ne modifient donc jamais le même dossier, et les fichiers ouverts dans votre copie ne changent pas. Les branches créées par les agents apparaissent dans `git branch`. Les dossiers restent sur le disque après le run, jusqu'au nettoyage.

## Loops fournies

Une loop est un fichier Markdown dans `factory/projects/main/loops/`, dans votre dépôt. L'en-tête YAML déclare le déclencheur, l'agent et les changements de labels ; le corps est le prompt, dans lequel `{{ item.title }}` est remplacé par le titre de l'issue ou de la pull request.

| Loop | Déclencheur | Travail de l'agent | Labels |
| --- | --- | --- | --- |
| `implement-issue` | Issue ouverte avec `ready-for-agent`, sans pull request ouverte qui la ferme. | Crée une branche, implémente l'issue, ouvre une pull request. | Remplace `ready-for-agent` par `agent-working` au départ, retire `agent-working` à la fin. |
| `review-pr` | Pull request ouverte, hors brouillon, sans label de revue. | Lit le diff et publie un commentaire de revue. | Ajoute `agent-reviewing` au départ, puis `agent-approved` ou `agent-changes-requested` selon le résultat. |

Les deux loops s'enchaînent sans se connaître : la pull request ouverte par la première correspond au déclencheur de la seconde.

Pour ajouter une loop, créez un fichier dans le même dossier. La [référence des loops](https://docs.usine.dev/reference/configuration/loops/) décrit tous les champs. Les agents sont dans `factory/agents/` : un fichier par agent, avec le modèle dans l'en-tête et les consignes permanentes dans le corps.

## Dossiers

Dans votre dépôt, après le premier démarrage :

```
factory/                  vos loops et agents, au format de usine
  usine.yaml              dépôt surveillé et labels
  agents/                 developer.md, reviewer.md
  projects/main/loops/    implement-issue.md, review-pr.md
.mini-factory/            le programme, ignoré par git
  factory/                modèle copié au premier démarrage
  src/
    main.ts               boucle poll, match, claim
    run.ts                un run : dossier, prompt, agent, labels de fin
    checkout.ts           worktrees git
    github.ts             accès à GitHub avec votre connexion gh
    log.ts                affichage
    clean.ts              suppression des dossiers de run
  runs/                   un worktree et un log par run
```

## Différences avec usine

mini-factory ignore ces champs si une loop les déclare : `approval`, `ci`, `labels.on_green` et les déclencheurs `schedule`. Il n'a pas d'interface web, pas d'historique des runs et pas de reprise après un arrêt : un run interrompu par `Ctrl-C` est perdu, et son issue garde le label posé au départ.

Une même loop démarre au plus trois fois sur le même élément ; il faut ensuite redémarrer le programme. Cette limite arrête une loop dont le déclencheur reste vrai après chaque run.

Le dossier `factory/` se charge tel quel dans usine. Le [quickstart](https://docs.usine.dev/get-started/quickstart/) explique comment passer au produit complet.

## Sécurité

Les agents s'exécutent sans demande de permission et avec votre connexion GitHub. Ils peuvent lancer n'importe quelle commande sur votre machine et pousser sur tous les dépôts auxquels vous avez accès en écriture. Le texte d'une issue fait partie du prompt : ne surveillez pas un dépôt où des inconnus peuvent créer des issues.

## Nettoyage

```sh
node --no-warnings .mini-factory/src/clean.ts
```

Cette commande supprime les dossiers de run et les logs. Les branches et pull requests créées par les agents restent, en local et sur GitHub. Pour désinstaller mini-factory, lancez cette commande puis supprimez le dossier `.mini-factory`.
