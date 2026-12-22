# Built from the repository root, because the web pages are copied in too.
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /src
COPY platform-api/pom.xml .
COPY platform-api/src src
RUN mvn -q -B package

FROM eclipse-temurin:21-jre
WORKDIR /srv
COPY --from=build /src/target/platform-api.jar app.jar
COPY --from=build /src/target/lib lib
COPY web web
ENV WEB_DIR=/srv/web
USER 65534
EXPOSE 8080
CMD ["java", "-cp", "app.jar:lib/*", "org.oimgis.App"]
