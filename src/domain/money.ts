import Decimal from "decimal.js";
import { InvalidMoneyError, CurrencyMismatchError } from "./errors";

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
        return Money.from({ amount: "0", currency: currency });
    }

    toString(): string { return this.value.toFixed(2) }
    toJSON(): MoneyProps { return { amount: this.value.toFixed(2), currency: this.currency } }

    private assertSameCurrency(other: Money): void {
        if (other.currency !== this.currency) {
            throw new CurrencyMismatchError(this.currency, other.currency)
        }
    }

    private static fromDecimal(amount: Decimal, currency: string): Money {
        return new Money(amount, currency);
    }

    add(other: Money): Money {
        this.assertSameCurrency(other)

        const newAmount = this.value.plus(other.value)
        return Money.fromDecimal(newAmount, this.currency)
    }

    subtract(other: Money): Money {
        this.assertSameCurrency(other)

        const newAmount = this.value.minus(other.value)
        return Money.fromDecimal(newAmount, this.currency)
    }

    negate(): Money {
        const newAmount = this.value.negated()
        return Money.fromDecimal(newAmount, this.currency)
    }

    isZero(): boolean {
        return this.value.equals(0)
    }

    isPositive(): boolean {
        return this.value.greaterThan(0)
    }

    isNegative(): boolean {
        return this.value.lessThan(0)
    }

    isLessThan(other: Money): boolean {
        this.assertSameCurrency(other)

        return this.value.lessThan(other.value)
    }

    equals(other: Money): boolean {
        this.assertSameCurrency(other)

        return this.value.equals(other.value)
    }
}