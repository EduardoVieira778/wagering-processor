import { describe, it, expect } from "bun:test";
import { Money } from "./money";
import { InvalidMoneyError, CurrencyMismatchError } from "./errors";

const brl = (amount: string) => Money.from({ amount, currency: "BRL" });
const usd = (amount: string) => Money.from({ amount, currency: "USD" });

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

describe("Money operações", () => {
  it("add soma corretamente", () => {
    expect(brl("10.50").add(brl("2.25")).toString()).toBe("12.75");
  });

  it("0.1 + 0.2 dá exatamente 0.30", () => {
    expect(brl("0.1").add(brl("0.2")).toString()).toBe("0.30");
  });

  it("subtract subtrai corretamente", () => {
    expect(brl("30").subtract(brl("10.50")).toString()).toBe("19.50");
  });

  it("subtract pode resultar em negativo", () => {
    const result = brl("10").subtract(brl("30"));
    expect(result.toString()).toBe("-20.00");
    expect(result.isNegative()).toBe(true);
  });

  it("negate inverte o sinal", () => {
    expect(brl("25").negate().toString()).toBe("-25.00");
  });

  it("é imutável: add não altera a instância original", () => {
    const a = brl("10");
    const b = brl("5");
    a.add(b);
    expect(a.toString()).toBe("10.00");
    expect(b.toString()).toBe("5.00");
  });
});

describe("Money conflito de moeda", () => {
  it("add lança CurrencyMismatchError", () => {
    expect(() => brl("10").add(usd("10"))).toThrow(CurrencyMismatchError);
  });
  it("subtract lança CurrencyMismatchError", () => {
    expect(() => brl("10").subtract(usd("10"))).toThrow(CurrencyMismatchError);
  });
  it("isLessThan lança CurrencyMismatchError", () => {
    expect(() => brl("10").isLessThan(usd("10"))).toThrow(CurrencyMismatchError);
  });
  it("equals lança CurrencyMismatchError", () => {
    expect(() => brl("10").equals(usd("10"))).toThrow(CurrencyMismatchError);
  });
});

describe("Money consultas", () => {
  it("isZero", () => {
    expect(brl("0").isZero()).toBe(true);
    expect(brl("1").isZero()).toBe(false);
  });

  it("isPositive: zero NÃO é positivo", () => {
    expect(brl("1").isPositive()).toBe(true);
    expect(brl("0").isPositive()).toBe(false);
    expect(brl("1").negate().isPositive()).toBe(false);
  });

  it("isNegative", () => {
    expect(brl("1").negate().isNegative()).toBe(true);
    expect(brl("0").isNegative()).toBe(false);
  });

  it("isLessThan", () => {
    expect(brl("1").isLessThan(brl("2"))).toBe(true);
    expect(brl("2").isLessThan(brl("1"))).toBe(false);
    expect(brl("2").isLessThan(brl("2"))).toBe(false);
  });

  it("equals compara valor, não formato", () => {
    expect(brl("10").equals(brl("10.00"))).toBe(true);
    expect(brl("10").equals(brl("11"))).toBe(false);
  });
});