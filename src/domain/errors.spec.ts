import { describe, it, expect } from "bun:test";
import { DomainError, InvalidMoneyError, CurrencyMismatchError } from "./errors";

describe("InvalidMoneyError", () => {
    it("é um DomainError", () => {
        const error = new InvalidMoneyError("Dinheiro inválido");
        expect(error instanceof DomainError).toBe(true);
    });
    it("tem o nome da própria classe", () => {
        const error = new InvalidMoneyError("Dinheiro inválido");
        expect(error.name).toBe("InvalidMoneyError")
    });
});

describe("CurrencyMismatchError", () =>{
    it("é um DomainError", () => {
        const error = new CurrencyMismatchError("BRL", "USD");
        expect(error instanceof DomainError).toBe(true);
    });
    it("tem o nome da própria classe", () => {
        const error = new CurrencyMismatchError("BRL", "USD");
        expect(error.name).toBe("CurrencyMismatchError")
    });
    it("monta a mensagem com as duas moedas", () => {
        const error = new CurrencyMismatchError("BRL", "USD");
        expect(error.message).toBe("Moedas diferentes: BRL e USD")
    });
});