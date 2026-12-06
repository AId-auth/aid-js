# @aid-auth/types

Tipos del contrato de [Aid](https://github.com/AId-auth/aid-js): permisos con presupuesto y revocables para agentes de IA.

```sh
npm i @aid-auth/types
```

```ts
// Solo tipos y constantes, sin dependencias
import type { Charge, Grant, ErrorCode } from '@aid-auth/types';
import { ERROR_STATUS } from '@aid-auth/types';

// Schemas zod (necesita zod ^4)
import { ChargeRequest } from '@aid-auth/types/zod';
const body = ChargeRequest.parse(req.body);
```

Todo viaja en `snake_case`, con montos en CLP enteros y fechas ISO 8601 UTC.
