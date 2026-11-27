import Decimal from "decimal.js";
import { InvalidMoneyError } from "./errors";

const PADRAO_MOEDA = /^[A-Z]{3}$/;
const PADRAO_VALOR = /^\d+(\.\d{1,2})?$/;

export interface MoneyProps {
    amount: string;
    currency: string;
}

export class Money {
    private constructor(
        private readonly value: Decimal,
        public readonly currency: string,
    ) { }

    static from(props: MoneyProps): Money {
        if (!PADRAO_MOEDA.test(props.currency)) {
            throw new InvalidMoneyError("Tipo de moeda inválido");
        }
        if (!PADRAO_VALOR.test(props.amount) || typeof props.amount !== "string") {
            throw new InvalidMoneyError(`O valor ${props.amount} é inválido`);
        }

        const valorDecimal = new Decimal(props.amount);

        return new Money(valorDecimal, props.currency);
    }

    static zero(currency: string): Money {
        return Money.from({amount: "0", currency: currency});
    }

    toString(): string { return this.value.toFixed(2) }
    toJSON(): MoneyProps { return { amount: this.value.toFixed(2), currency: this.currency } }
}