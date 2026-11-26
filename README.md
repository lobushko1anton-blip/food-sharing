# Food Sharing

Food Sharing — навчальний вебзастосунок локального обміну та продажу надлишків домашньої їжі. Покупці знаходять і бронюють страви, продавці публікують оголошення та обробляють замовлення, а модератори перевіряють оголошення.

Застосунок використовує React, TypeScript, Vite, Tailwind CSS, React Router і Vitest. Дані прототипу зберігаються в браузері через `localStorage`.

## Локальний запуск

За наявності Node.js і npm виконайте з кореня проєкту:

```sh
npm ci
npm run dev
```

Відкрийте адресу, яку виведе Vite. Якщо PowerShell блокує `npm.ps1`, використовуйте `npm.cmd`.

## Перевірки

```sh
npm run check
npm test
npm run smoke
npm run build
```

Production-збірка з’являється в `dist/`. Правила розроблення описано в [AGENTS.md](AGENTS.md).
