import { describe, it, expect } from "bun:test";
import { Money } from "./money";
import { InvalidMoneyError } from "./errors";

describe("Money.from", () => {
  describe("entradas válidas", () => {
    it("valor 25", () => {
      const money = Money.from({ amount: "25", currency: "BRL" });
      expect(money.toString()).toBe("25.00");
    });
    it("valor 25.5", () => {
      const money = Money.from({ amount: "25.5", currency: "BRL" });
      expect(money.toString()).toBe("25.50");
    });
    it("valor 0", () => {
      const money = Money.from({ amount: "0", currency: "BRL" });
      expect(money.toString()).toBe("0.00");
    });
  });

  describe("amount inválido", () => {
    const amounts = ["", "NaN", "Infinity", "1e3", "1.234", "-5", "abc", " 25"];
    amounts.forEach(amount => {
      it(`rejeita ${amount}`, () => {
        expect(() => Money.from({ amount, currency: "BRL" })).toThrow(InvalidMoneyError);
      });
    });
  });

  describe("moeda inválida", () => {
    const currencys = ["brl", "BR", "BRLL", ""];
    currencys.forEach(currency => {
      it(`rejeita ${currency}`, () => {
        expect(() => Money.from({ amount: "0", currency: currency })).toThrow(InvalidMoneyError);
      });
    });
  });

  describe("amount como número", () => {
    it(`rejeita amount: 25`, () => {
      const amount = 25 as unknown as string
      expect(() => Money.from({ amount: amount, currency: "BRL" })).toThrow(InvalidMoneyError);
    });
  });

  describe("retorna o objeto do valor", () => {
    it("valor 25.5 e moeda BRL", () => {
      const money = Money.from({ amount: "25.5", currency: "BRL" });
      expect(money.toJSON()).toEqual({amount: "25.50", currency: "BRL"});
    });
  });
});

describe("Money.zero", () => {
  it("zero(BRL)", () => {
    const money = Money.zero("BRL");
    expect(money.toString()).toBe("0.00");
  });

  it(`zero(brl)`, () => {
    expect(() => Money.zero("brl")).toThrow(InvalidMoneyError);
  });
});