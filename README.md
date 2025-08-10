docker run --name postgres-db \
  -e POSTGRES_PASSWORD=root \
  -e POSTGRES_USER=root \
  -e POSTGRES_DB=remreview \
  -p 5432:5432 \
  -d postgres