import React from "react";
import { StyleSheet, View } from "react-native";
import type { Account } from "./remote";

export function BrandMark({
  service,
  color,
  size = 18,
}: {
  service: Account["service"];
  color: string;
  size?: number;
}) {
  if (service === "Claude") {
    const angles = ["0deg", "30deg", "60deg", "90deg", "120deg", "150deg"];
    return (
      <View
        accessible={false}
        style={[styles.box, { width: size, height: size }]}
      >
        {angles.map((angle) => (
          <View
            key={angle}
            style={{
              position: "absolute",
              width: 1.8,
              height: size * 0.88,
              borderRadius: 1,
              backgroundColor: color,
              transform: [{ rotate: angle }],
            }}
          />
        ))}
      </View>
    );
  }
  if (service === "Antigravity") {
    const legH = size * 0.78;
    const legW = 2.4;
    return (
      <View
        accessible={false}
        style={[styles.box, { width: size, height: size }]}
      >
        <View
          style={{
            position: "absolute",
            width: legW,
            height: legH,
            borderRadius: 2,
            backgroundColor: color,
            transform: [{ translateX: -size * 0.19 }, { rotate: "22deg" }],
          }}
        />
        <View
          style={{
            position: "absolute",
            width: legW,
            height: legH,
            borderRadius: 2,
            backgroundColor: color,
            transform: [{ translateX: size * 0.19 }, { rotate: "-22deg" }],
          }}
        />
        <View
          style={{
            position: "absolute",
            bottom: size * 0.24,
            width: size * 0.34,
            height: 2,
            borderRadius: 1,
            backgroundColor: color,
          }}
        />
      </View>
    );
  }
  const petals = ["0deg", "60deg", "120deg"];
  return (
    <View
      accessible={false}
      style={[styles.box, { width: size, height: size }]}
    >
      {petals.map((angle) => (
        <View
          key={angle}
          style={{
            position: "absolute",
            width: size * 0.56,
            height: size * 0.86,
            borderRadius: size * 0.28,
            borderWidth: 1.5,
            borderColor: color,
            transform: [{ rotate: angle }],
          }}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    alignItems: "center",
    justifyContent: "center",
  },
});
